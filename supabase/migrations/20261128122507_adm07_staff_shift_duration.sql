-- The booking time remains arrival at the customer. Travel occupies the interval before arrival.
-- NULL preserves the pre-existing schedule of legacy passes with no recorded travel.
alter table public.staff_jobs add column travel_minutes integer check (travel_minutes between 0 and 1440);
alter table public.staff_assignment_versions add column travel_minutes integer check (travel_minutes between 0 and 1440);
alter table public.staff_jobs add constraint staff_shift_total_minutes
 check (coalesce(travel_minutes,0) + coalesce(estimated_minutes,0) <= 1440);

create function private.staff_shift_range(p_arrival timestamptz,p_onsite integer,p_travel integer)
returns tstzrange language sql immutable set search_path=pg_catalog as $$
 select case when p_onsite is not null then
 tstzrange(p_arrival-make_interval(mins=>coalesce(p_travel,0)),p_arrival+make_interval(mins=>p_onsite),'[)') end;
$$;
revoke all on function private.staff_shift_range(timestamptz,integer,integer) from public,anon,authenticated;

create or replace function private.staff_assignment_guard() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare j public.staff_jobs; begin
 if tg_op='UPDATE' and old.assignment_source='admin' and old.status<>'released' and new.status='released'
 and not private.is_booking_admin_aal2() and auth.uid() is not null then
 raise exception 'Kontakta Martin direkt vid sjukdom eller annat viktigt förhinder. Tilldelningen hanteras av admin.'; end if;
 if new.status in ('assigned','claimed') and (tg_op='INSERT' or old.status='released' or new.staff_user_id<>old.staff_user_id or new.job_id<>old.job_id) then
 select * into j from public.staff_jobs where id=new.job_id for update;
 -- Lock one staff identity across all their shifts and blocks, including concurrent assignments.
 perform 1 from public.staff_profiles where user_id=new.staff_user_id and status='active' for update;
 if not found then raise exception 'Personalen är inte aktiv.'; end if;
 if j.status in ('completed','cancelled') or j.estimated_minutes is null then raise exception 'Passet behöver en giltig tid och längd före tilldelning.'; end if;
 if exists(select 1 from public.staff_unavailability b where b.staff_user_id=new.staff_user_id
 and tstzrange(b.starts_at,b.ends_at,'[)') && private.staff_shift_range(j.scheduled_start,j.estimated_minutes,j.travel_minutes)) then raise exception 'Personalen har en blockering under passet.'; end if;
 if exists(select 1 from public.staff_job_assignments a join public.staff_jobs other on other.id=a.job_id
 where a.staff_user_id=new.staff_user_id and a.id<>new.id and a.status in ('assigned','claimed','completed') and other.status<>'cancelled'
 and private.staff_shift_range(other.scheduled_start,other.estimated_minutes,other.travel_minutes) && private.staff_shift_range(j.scheduled_start,j.estimated_minutes,j.travel_minutes)) then raise exception 'Personalen har ett överlappande pass.'; end if;
 new.schedule_version:=j.schedule_version; new.confirmation_requested_at:=now(); new.confirmed_at:=null; new.reminder_at:=null;new.flagged_at:=null;
 end if;
 return new;
end $$;

create or replace function private.staff_assignment_notice() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if new.status in ('assigned','claimed') and (tg_op='INSERT' or old.status='released' or new.schedule_version<>old.schedule_version) then
 insert into public.staff_assignment_versions(assignment_id,schedule_version,scheduled_start,estimated_minutes,travel_minutes,requested_at)
 select new.id,new.schedule_version,j.scheduled_start,j.estimated_minutes,j.travel_minutes,new.confirmation_requested_at from public.staff_jobs j where j.id=new.job_id on conflict do nothing;
 insert into public.staff_notifications(assignment_id,schedule_version,recipient,kind)
 values(new.id,new.schedule_version,new.staff_user_id,case when tg_op='INSERT' then 'assigned' else 'changed' end) on conflict do nothing;
 end if; return new;
end $$;

create or replace function private.staff_schedule_guard() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare a record; begin
 new.schedule_version:=old.schedule_version;
 if new.scheduled_start is distinct from old.scheduled_start or new.estimated_minutes is distinct from old.estimated_minutes
 or new.travel_minutes is distinct from old.travel_minutes then
 new.schedule_version:=old.schedule_version+1;
 for a in select staff_user_id from public.staff_job_assignments where job_id=new.id and status in ('assigned','claimed') order by staff_user_id loop
 perform 1 from public.staff_profiles where user_id=a.staff_user_id for update;
 if new.estimated_minutes is null then raise exception 'Tilldelat pass måste ha en längd.'; end if;
 if exists(select 1 from public.staff_job_assignments x join public.staff_jobs j on j.id=x.job_id
 where x.staff_user_id=a.staff_user_id and x.job_id<>new.id and x.status in ('assigned','claimed','completed') and j.status<>'cancelled'
 and private.staff_shift_range(j.scheduled_start,j.estimated_minutes,j.travel_minutes) && private.staff_shift_range(new.scheduled_start,new.estimated_minutes,new.travel_minutes)) then raise exception 'Den nya tiden överlappar ett annat tilldelat pass.'; end if;
 end loop;
 end if; return new;
end $$;

create or replace function public.staff_planning() returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare planner boolean:=private.is_booking_admin_aal2();s timestamptz:=((now() at time zone 'Europe/Stockholm')::date)::timestamp at time zone 'Europe/Stockholm';e timestamptz;begin
 if not planner and not private.is_active_staff() then raise exception 'Active staff account required';end if;
 e:=(((now() at time zone 'Europe/Stockholm')::date)+56)::timestamp at time zone 'Europe/Stockholm';
 perform private.staff_refresh_reminders();
 return jsonb_build_object('planner',planner,'today',(s at time zone 'Europe/Stockholm')::date,'userId',auth.uid(),
 'staff',coalesce((select jsonb_agg(jsonb_build_object('user_id',user_id,'display_name',display_name)) from public.staff_profiles where status='active' and (planner or user_id=auth.uid())),'[]'),
 'blocks',coalesce((select jsonb_agg(to_jsonb(b)) from public.staff_unavailability b where ends_at>s and starts_at<e and (planner or staff_user_id=auth.uid())),'[]'),
 'jobs',coalesce((select jsonb_agg(jsonb_build_object('id',j.id,'scheduled_start',j.scheduled_start,'estimated_minutes',j.estimated_minutes,'travel_minutes',j.travel_minutes,'required_staff',j.required_staff,'status',j.status,'service_label',j.service_label,'schedule_version',j.schedule_version)) from public.staff_jobs j
 where j.scheduled_start-make_interval(mins=>coalesce(j.travel_minutes,0))<e and j.scheduled_start+make_interval(mins=>coalesce(j.estimated_minutes,1440))>s and (planner or exists(select 1 from public.staff_job_assignments a where a.job_id=j.id and a.staff_user_id=auth.uid() and a.status in ('claimed','assigned','completed')))),'[]'),
 'assignments',coalesce((select jsonb_agg(to_jsonb(a)||jsonb_build_object('conflict',exists(select 1 from public.staff_unavailability b where b.staff_user_id=a.staff_user_id and tstzrange(b.starts_at,b.ends_at,'[)') && private.staff_shift_range(j.scheduled_start,j.estimated_minutes,j.travel_minutes)))) from public.staff_job_assignments a join public.staff_jobs j on j.id=a.job_id where j.scheduled_start-make_interval(mins=>coalesce(j.travel_minutes,0))<e and j.scheduled_start+make_interval(mins=>coalesce(j.estimated_minutes,1440))>s and a.status in ('assigned','claimed','completed') and (planner or a.staff_user_id=auth.uid())),'[]'),
 'notifications',coalesce((select jsonb_agg(to_jsonb(n)||jsonb_build_object('job_id',a.job_id,'scheduled_start',j.scheduled_start)) from public.staff_notifications n join public.staff_job_assignments a on a.id=n.assignment_id join public.staff_jobs j on j.id=a.job_id where n.read_at is null and a.status in ('assigned','claimed') and n.schedule_version=a.schedule_version and j.status not in ('completed','cancelled') and (n.recipient=auth.uid() or (planner and n.recipient is null)) and (a.confirmed_at is null or n.kind in ('assigned','changed'))),'[]'));
end $$;

create or replace function public.staff_get_job(p_job_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  job_record public.staff_jobs%rowtype;
  assignment_record public.staff_job_assignments%rowtype;
  has_assignment boolean := false;
begin
  if not private.is_active_staff() then raise exception 'Active staff account required'; end if;
  select * into job_record from public.staff_jobs where id = p_job_id;
  if not found then raise exception 'Job not found'; end if;
  select * into assignment_record from public.staff_job_assignments
  where job_id = p_job_id and staff_user_id = auth.uid() and status in ('claimed', 'assigned', 'completed') limit 1;
  has_assignment := found;
  if not has_assignment and job_record.status not in ('open', 'in_progress') then raise exception 'Job is not available'; end if;
  if not has_assignment and (
    select count(*) from public.staff_job_assignments
    where job_id = p_job_id and status in ('claimed', 'assigned', 'completed')
  ) >= job_record.required_staff then raise exception 'Passet är redan fullbemannat'; end if;

  return jsonb_build_object(
    'id', job_record.id,
    'scheduledStart', job_record.scheduled_start,
    'estimatedMinutes', job_record.estimated_minutes,
    'travelMinutes', job_record.travel_minutes,
    'requiredStaff', job_record.required_staff,
    'status', job_record.status,
    'serviceLabel', job_record.service_label,
    'housingType', job_record.housing_type,
    'serviceScope', job_record.service_scope,
    'windowCount', job_record.window_count,
    'areaLabel', job_record.area_label,
    'claimReleaseDeadline', job_record.claim_release_deadline,
    'assigned', has_assignment,
    'assignmentId', assignment_record.id,
    'assignmentSource', assignment_record.assignment_source,
    'scheduleVersion', job_record.schedule_version,
    'confirmedAt', assignment_record.confirmed_at,
    'assignmentStatus', case when has_assignment then assignment_record.status else null end,
    'customerName', case when has_assignment then job_record.customer_name else null end,
    'customerPhone', case when has_assignment then job_record.customer_phone else null end,
    'address', case when has_assignment then job_record.address else null end,
    'postalCode', case when has_assignment then job_record.postal_code else null end,
    'practicalNote', case when has_assignment then job_record.practical_note else null end,
    'estimatedCommissionOre', coalesce(
      (select amount_ore from public.staff_job_commissions where job_id = p_job_id and staff_user_id = auth.uid()),
      round(job_record.commission_base_ex_vat_ore::numeric * job_record.commission_rate_basis_points / 10000 / greatest(job_record.required_staff, 1))::bigint
    ),
    'commission', case when has_assignment then (
      select to_jsonb(commission) - 'commission_base_ex_vat_ore'
      from public.staff_job_commissions commission
      where commission.job_id = p_job_id and commission.staff_user_id = auth.uid()
    ) else null end,
    'checklist', case when has_assignment then coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', item.id, 'label', item.label, 'helpText', item.help_text,
        'required', item.required, 'sortOrder', item.sort_order,
        'completed', item.completed, 'completedAt', item.completed_at, 'note', item.note
      ) order by item.sort_order, item.created_at)
      from public.staff_job_checklist_items item where item.job_id = p_job_id
    ), '[]'::jsonb) else '[]'::jsonb end,
    'activeTimer', case when has_assignment then (
      select jsonb_build_object('id', entry.id, 'jobId', entry.job_id, 'startedAt', entry.started_at)
      from public.staff_time_entries entry
      where entry.staff_user_id = auth.uid() and entry.ended_at is null limit 1
    ) else null end,
    'workedSeconds', case when has_assignment then coalesce((
      select sum(greatest(0, extract(epoch from (entry.ended_at - entry.started_at))))::bigint
      from public.staff_time_entries entry
      where entry.job_id = p_job_id and entry.staff_user_id = auth.uid() and entry.ended_at is not null
    ), 0) else 0 end
  );
end;
$$;

drop function public.staff_list_jobs();
create or replace function public.staff_list_jobs()
returns table (
  id uuid,
  scheduled_start timestamp with time zone,
  estimated_minutes integer,
  required_staff smallint,
  claimed_staff bigint,
  status text,
  service_label text,
  area_label text,
  estimated_commission_ore bigint,
  my_assignment_status text,
  my_commission_ore bigint,
  my_worked_seconds bigint,
  my_confirmed_at timestamptz,
  travel_minutes integer
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
begin
  if not private.is_active_staff() then raise exception 'Active staff account required'; end if;
  return query
  select
    job.id, job.scheduled_start, job.estimated_minutes, job.required_staff,
    (select count(*) from public.staff_job_assignments all_assignments where all_assignments.job_id = job.id and all_assignments.status in ('claimed', 'assigned', 'completed')),
    job.status, job.service_label, job.area_label,
    coalesce(commission.amount_ore, round(job.commission_base_ex_vat_ore::numeric * job.commission_rate_basis_points / 10000 / greatest(job.required_staff, 1))::bigint),
    assignment.status,
    commission.amount_ore,
    coalesce(commission.worked_seconds, 0),
    assignment.confirmed_at,
    job.travel_minutes
  from public.staff_jobs job
  left join public.staff_job_assignments assignment
    on assignment.job_id = job.id and assignment.staff_user_id = auth.uid() and assignment.status in ('claimed', 'assigned', 'completed')
  left join public.staff_job_commissions commission
    on commission.job_id = job.id and commission.staff_user_id = auth.uid()
  where (job.status in ('open', 'in_progress')
      and job.scheduled_start >= now() - interval '8 hours'
      and (select count(*) from public.staff_job_assignments open_assignments where open_assignments.job_id = job.id and open_assignments.status in ('claimed', 'assigned', 'completed')) < job.required_staff)
     or assignment.id is not null
  order by job.scheduled_start;
end;
$$;
revoke all on function public.staff_list_jobs() from public,anon;
grant execute on function public.staff_list_jobs() to authenticated;

create function public.admin_staff_shift_proposal(p_booking_id text,p_people integer default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare
 b public.bookings;
 o public.booking_work_orders;
 r public.work_order_time_rules;
 estimate jsonb;
 people integer;
 onsite integer;
 travel integer;
 onsite_source text;
 travel_source text;
 route_origin text;
 previous_time time;
begin
 if not private.is_booking_admin_aal2() then raise exception 'Admin AAL2 required';end if;
 select * into strict b from public.bookings where id::text=p_booking_id;
 select * into o from public.booking_work_orders where booking_id=p_booking_id;
 people:=coalesce(p_people,o.planned_people,(b.capacity_estimate->>'staff')::integer,1);
 if people not between 1 and 20 then raise exception 'Ange 1–20 putsare.';end if;

 if o.manual_minutes is not null then
  onsite:=o.manual_minutes; onsite_source:='Arbetsorderns manuella platstid';
 elsif b.capacity_estimate->'manualAssessment' is not null and (b.capacity_estimate->>'staff')::integer=people then
  onsite:=ceil((b.capacity_estimate->>'rawMinutes')::numeric); onsite_source:='Bokningens manuella bedömning';
 elsif b.capacity_estimate->'manualAssessment' is null and b.capacity_estimate->'model' is not null and b.window_groups is not null then
  estimate:=public.capacity_calculate(b.window_groups,people,b.capacity_estimate->'model');
  onsite:=ceil((estimate->>'rawMinutes')::numeric); onsite_source:='Bokningens fönstergrupper och tidsmodell';
 else
  select * into r from public.work_order_time_rules where housing_type=b.housing_type and service_scope=b.service_scope;
  if found and b.addons ~ '[0-9]+ utan spröjs' and b.addons ~ '[0-9]+ med spröjs' then
   onsite:=ceil((r.fixed_person_minutes+
    ((regexp_match(b.addons,'([0-9]+) utan spröjs'))[1])::numeric*r.regular_person_minutes+
    ((regexp_match(b.addons,'([0-9]+) med spröjs'))[1])::numeric*r.muntins_person_minutes)/people);
   onsite_source:='Arbetsorderns tidsregel för bokade fönster';
  end if;
 end if;
 if onsite not between 1 and 1440 then onsite:=null;end if;

 travel:=o.travel_minutes;
 if travel is not null then
  travel_source:='Arbetsorderns restid';
 else
  -- The prior booking is a proposed origin, not an assumption about the crew's actual route.
  select max(booking_time::time) into previous_time from public.bookings
   where booking_date=b.booking_date and booking_time::time<b.booking_time::time
    and status in ('pending','confirmed','completed');
  select min(address) into route_origin from public.bookings
   where booking_date=b.booking_date and booking_time::time=previous_time
    and status in ('pending','confirmed','completed')
   having count(*)=1;
  if route_origin is not null then
   select minutes into travel from public.capacity_routes
    where capacity_routes.origin=lower(btrim(route_origin)) and destination=lower(btrim(b.address));
   if travel is not null then travel_source:='Verifierad rutt från föregående bokning: '||route_origin;end if;
  end if;
 end if;
 return jsonb_build_object('people',people,'onsite',onsite,'travel',travel,
  'onsiteSource',case when onsite is not null then onsite_source end,'travelSource',travel_source);
end $$;
revoke all on function public.admin_staff_shift_proposal(text,integer) from public,anon;
grant execute on function public.admin_staff_shift_proposal(text,integer) to authenticated;

create function public.admin_create_staff_shift(p_booking_id text,p_onsite integer,p_travel integer,p_people integer,p_template uuid default null)
returns uuid language plpgsql security definer set search_path=pg_catalog,public as $$
declare result uuid;begin
 if not private.is_booking_admin_aal2() then raise exception 'Admin AAL2 required';end if;
 if p_onsite is null or p_onsite not between 1 and 1440 or p_travel is null or p_travel not between 0 and 1440
 or p_onsite+p_travel>1440 or p_people is null or p_people not between 1 and 20 then
  raise exception 'Ange antal putsare, tid på plats och restid. Passet får vara högst 24 timmar.';
 end if;
 perform pg_advisory_xact_lock(hashtextextended('staff-shift:'||p_booking_id,0));
 if exists(select 1 from public.staff_jobs where booking_id=p_booking_id) then
  raise exception 'Bokningen har redan ett pass. Ändra det i planeringskalendern.';
 end if;
 result:=public.admin_upsert_staff_job_from_booking(p_booking_id,null,p_onsite,p_people,p_template);
 update public.staff_jobs set travel_minutes=p_travel where id=result;
 update public.booking_work_orders set travel_minutes=p_travel,revision=revision+1 where booking_id=p_booking_id and travel_minutes is distinct from p_travel;
 return result;
end $$;
revoke all on function public.admin_create_staff_shift(text,integer,integer,integer,uuid) from public,anon;
grant execute on function public.admin_create_staff_shift(text,integer,integer,integer,uuid) to authenticated;

create function public.admin_update_staff_shift(p_job_id uuid,p_version bigint,p_day date,p_arrival time,p_onsite integer,p_travel integer)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare arrival timestamptz; booking text;begin
 if not private.is_booking_admin_aal2() then raise exception 'Admin AAL2 required';end if;
 if p_day is null or p_arrival is null or p_onsite is null or p_onsite not between 1 and 1440
 or (p_travel is not null and p_travel not between 0 and 1440) or p_onsite+coalesce(p_travel,0)>1440 then
  raise exception 'Ange giltig ankomst, platstid och restid. Passet får vara högst 24 timmar.';
 end if;
 arrival:=(p_day+p_arrival) at time zone 'Europe/Stockholm';
 if (arrival at time zone 'Europe/Stockholm')::time<>p_arrival then raise exception 'Tiden finns inte vid omställning till sommartid.';end if;
 update public.staff_jobs set scheduled_start=arrival,estimated_minutes=p_onsite,travel_minutes=p_travel,
 claim_release_deadline=arrival-interval '24 hours' where id=p_job_id and schedule_version=p_version and status not in ('completed','cancelled')
 returning booking_id into booking;
 if not found then raise exception 'Passet har ändrats. Uppdatera planeringen.' using errcode='40001';end if;
 update public.booking_work_orders set travel_minutes=p_travel,revision=revision+1 where booking_id=booking and travel_minutes is distinct from p_travel;
end $$;
revoke all on function public.admin_update_staff_shift(uuid,bigint,date,time,integer,integer) from public,anon;
grant execute on function public.admin_update_staff_shift(uuid,bigint,date,time,integer,integer) to authenticated;

-- Save both parts of the work order in one schedule update.
create or replace function public.work_order_save(p_booking_id text,p_revision integer,p_data jsonb,p_review boolean default false) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare o public.booking_work_orders; b record; rule public.work_order_time_rules; proposal jsonb; people integer; mins integer; r integer; k text; overrides jsonb; j uuid;
begin
 if not private.is_booking_admin_aal2() then raise exception 'Admin AAL2 krävs' using errcode='42501'; end if;
 select * into o from public.booking_work_orders where booking_id=p_booking_id for update;
 if not found then raise exception 'Bokning saknas'; end if;
 if p_revision is distinct from o.revision then raise exception 'Bokningen har ändrats. Läs om arbetsordern.' using errcode='40001'; end if;
 if p_data is null or jsonb_typeof(p_data)<>'object' or octet_length(p_data::text)>24000 then raise exception 'Ogiltig arbetsplan'; end if;
 foreach k in array array['method','equipment','caution','planning_note'] loop
 if length(coalesce(p_data->>k,''))>3000 then raise exception 'Högst 3000 tecken per anteckning'; end if; end loop;
 overrides:=coalesce(p_data->'practical_override','{}');
 if jsonb_typeof(overrides)<>'object' or exists(select 1 from jsonb_each_text(overrides) e where e.key not in ('opens_inside','outdoor_water','access','home') or (case when e.key='access' then e.value not in ('unknown','customer_home','contact_required','accessible') else e.value not in ('yes','no','unknown') end)) then raise exception 'Ogiltiga praktiska uppgifter'; end if;
 people:=nullif(p_data->>'planned_people','')::integer; mins:=nullif(p_data->>'manual_minutes','')::integer;
 select * into b from public.bookings where id::text=p_booking_id;
 select * into rule from public.work_order_time_rules where housing_type=b.housing_type and service_scope=b.service_scope;
 proposal:=null;
 if found and people is not null and b.addons ~ '[0-9]+ utan spröjs' and b.addons ~ '[0-9]+ med spröjs' then
 proposal:=jsonb_build_object('rule',to_jsonb(rule),'people',people,'onsite_minutes',ceil((rule.fixed_person_minutes+
 ((regexp_match(b.addons,'([0-9]+) utan spröjs'))[1])::integer*rule.regular_person_minutes+
 ((regexp_match(b.addons,'([0-9]+) med spröjs'))[1])::integer*rule.muntins_person_minutes)/people),
 'calculated_at',now());
 end if;
 if (proposal->>'onsite_minutes')::numeric>1440 then raise exception 'Systemförslaget överstiger 1440 minuter på plats. Kontrollera tidsregeln.'; end if;
 update public.booking_work_orders set practical_override=overrides,method=nullif(btrim(p_data->>'method'),''),equipment=nullif(btrim(p_data->>'equipment'),''),
 caution=nullif(btrim(p_data->>'caution'),''),planning_note=nullif(btrim(p_data->>'planning_note'),''),planned_people=people,manual_minutes=mins,
 travel_minutes=nullif(p_data->>'travel_minutes','')::integer,packing_minutes=nullif(p_data->>'packing_minutes','')::integer,system_estimate=proposal,
 revision=revision+1,reviewed_at=case when p_review then now() else reviewed_at end,
 reviewed_by=case when p_review then auth.uid() else reviewed_by end,
 review_comment=case when p_review then left(p_data->>'review_comment',3000) else review_comment end
 where booking_id=p_booking_id returning revision into r;
 -- Reuse existing staffing job and assignments. Do not manufacture an estimate.
 select id into j from public.staff_jobs where booking_id=p_booking_id for update;
 if j is not null then
 if people is not null and people<(select count(*) from public.staff_job_assignments where job_id=j and status in ('claimed','assigned','completed')) then raise exception 'Frigör tilldelad personal innan planerat antal minskas'; end if;
 update public.staff_jobs set required_staff=coalesce(people,required_staff),estimated_minutes=coalesce(mins,(proposal->>'onsite_minutes')::integer),
 travel_minutes=nullif(p_data->>'travel_minutes','')::integer where id=j;
 end if;
 insert into public.work_order_history(booking_id,revision,kind,actor_id,actor_label,details)
 values(p_booking_id,r,'plan_saved',auth.uid(),private.work_order_actor(auth.uid()),jsonb_build_object('before',to_jsonb(o)-'booking_id','after',p_data,'system_estimate',proposal));
 if p_review then
 insert into public.work_order_history(booking_id,revision,kind,actor_id,actor_label,details)
 values(p_booking_id,r,'reviewed',auth.uid(),private.work_order_actor(auth.uid()),jsonb_build_object('comment',p_data->>'review_comment','snapshot',public.work_order_get(p_booking_id)-'history'));
 update public.follow_up_tasks set status='completed',completed_at=now(),completed_by=auth.uid(),updated_at=now() where idempotency_key='adm02-review-booking-'||p_booking_id;
 end if;
 return public.work_order_get(p_booking_id);
end $$;

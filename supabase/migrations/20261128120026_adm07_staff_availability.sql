-- ADM-07 builds on staff_jobs/assignments; assignment IDs remain usable by time reporting.
alter table public.staff_jobs add column schedule_version bigint not null default 1;
alter table public.staff_job_assignments
 add column schedule_version bigint not null default 1,
 add column confirmation_requested_at timestamptz not null default now(),
 add column confirmed_at timestamptz,
 add column reminder_at timestamptz,
 add column flagged_at timestamptz;

create table public.staff_unavailability (
 id uuid primary key default gen_random_uuid(), staff_user_id uuid not null references public.staff_profiles(user_id),
 starts_at timestamptz not null, ends_at timestamptz not null, all_day boolean not null,
 created_at timestamptz not null default now(), check(ends_at>starts_at)
);
create index staff_unavailability_range_idx on public.staff_unavailability(staff_user_id,starts_at,ends_at);
create table public.staff_assignment_versions (
 assignment_id uuid not null references public.staff_job_assignments(id) on delete restrict,
 schedule_version bigint not null, scheduled_start timestamptz not null, estimated_minutes integer,
 requested_at timestamptz not null, confirmed_at timestamptz, confirmed_by uuid references auth.users(id),
 primary key(assignment_id,schedule_version)
);
create table public.staff_notifications (
 id uuid primary key default gen_random_uuid(), assignment_id uuid not null references public.staff_job_assignments(id) on delete restrict,
 schedule_version bigint not null, recipient uuid references auth.users(id),
 kind text not null check(kind in ('assigned','changed','reminder','escalated')),
 created_at timestamptz not null default now(), read_at timestamptz,
 unique(assignment_id,schedule_version,kind)
);
-- RPC-only writes prevent direct edits of acknowledgements, owners or historical versions.
do $$ declare t text; begin
 foreach t in array array['staff_unavailability','staff_assignment_versions','staff_notifications'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 end loop;
end $$;
revoke insert,update,delete on public.staff_job_assignments from authenticated;

create function private.staff_assignment_guard() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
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
 and tstzrange(b.starts_at,b.ends_at,'[)') && tstzrange(j.scheduled_start,j.scheduled_start+make_interval(mins=>j.estimated_minutes),'[)')) then raise exception 'Personalen har en blockering under passet.'; end if;
 if exists(select 1 from public.staff_job_assignments a join public.staff_jobs other on other.id=a.job_id
 where a.staff_user_id=new.staff_user_id and a.id<>new.id and a.status in ('assigned','claimed','completed') and other.status<>'cancelled'
 and tstzrange(other.scheduled_start,other.scheduled_start+make_interval(mins=>other.estimated_minutes),'[)') && tstzrange(j.scheduled_start,j.scheduled_start+make_interval(mins=>j.estimated_minutes),'[)')) then raise exception 'Personalen har ett överlappande pass.'; end if;
 new.schedule_version:=j.schedule_version; new.confirmation_requested_at:=now(); new.confirmed_at:=null; new.reminder_at:=null;new.flagged_at:=null;
 end if;
 return new;
end $$;
create trigger adm07_assignment_guard before insert or update on public.staff_job_assignments for each row execute function private.staff_assignment_guard();

create function private.staff_assignment_notice() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if new.status in ('assigned','claimed') and (tg_op='INSERT' or old.status='released' or new.schedule_version<>old.schedule_version) then
 insert into public.staff_assignment_versions(assignment_id,schedule_version,scheduled_start,estimated_minutes,requested_at)
 select new.id,new.schedule_version,j.scheduled_start,j.estimated_minutes,new.confirmation_requested_at from public.staff_jobs j where j.id=new.job_id on conflict do nothing;
 insert into public.staff_notifications(assignment_id,schedule_version,recipient,kind)
 values(new.id,new.schedule_version,new.staff_user_id,case when tg_op='INSERT' then 'assigned' else 'changed' end) on conflict do nothing;
 end if; return new;
end $$;
create trigger adm07_assignment_notice after insert or update on public.staff_job_assignments for each row execute function private.staff_assignment_notice();

create function private.staff_schedule_guard() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare a record; begin
 new.schedule_version:=old.schedule_version;
 if new.scheduled_start is distinct from old.scheduled_start or new.estimated_minutes is distinct from old.estimated_minutes then
 new.schedule_version:=old.schedule_version+1;
 for a in select staff_user_id from public.staff_job_assignments where job_id=new.id and status in ('assigned','claimed') order by staff_user_id loop
 perform 1 from public.staff_profiles where user_id=a.staff_user_id for update;
 if new.estimated_minutes is null then raise exception 'Tilldelat pass måste ha en längd.'; end if;
 if exists(select 1 from public.staff_job_assignments x join public.staff_jobs j on j.id=x.job_id
 where x.staff_user_id=a.staff_user_id and x.job_id<>new.id and x.status in ('assigned','claimed','completed') and j.status<>'cancelled'
 and tstzrange(j.scheduled_start,j.scheduled_start+make_interval(mins=>j.estimated_minutes),'[)') && tstzrange(new.scheduled_start,new.scheduled_start+make_interval(mins=>new.estimated_minutes),'[)')) then raise exception 'Den nya tiden överlappar ett annat tilldelat pass.'; end if;
 end loop;
 end if; return new;
end $$;
create trigger adm07_schedule_guard before update on public.staff_jobs for each row execute function private.staff_schedule_guard();
create function private.staff_schedule_changed() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if new.schedule_version<>old.schedule_version then
 update public.staff_job_assignments set schedule_version=new.schedule_version,confirmation_requested_at=now(),confirmed_at=null,reminder_at=null,flagged_at=null where job_id=new.id and status in ('assigned','claimed');
 end if;return new;
end $$;
create trigger adm07_schedule_changed after update on public.staff_jobs for each row execute function private.staff_schedule_changed();

create function public.staff_save_unavailability(p_day date,p_all_day boolean,p_start time default null,p_end time default null) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare s timestamptz;e timestamptz;result uuid;today date:=(now() at time zone 'Europe/Stockholm')::date;begin
 if not private.is_active_staff() then raise exception 'Active staff account required';end if;
 if p_day is null or p_day<today or p_day>=today+56 or p_all_day is null then raise exception 'Välj en dag inom kommande åtta veckor.';end if;
 if not p_all_day and (p_start is null or p_end is null or p_end<=p_start) then raise exception 'Ange ett giltigt tidsintervall.';end if;
 s:=(p_day+case when p_all_day then time '00:00' else p_start end) at time zone 'Europe/Stockholm';
 e:=case when p_all_day then (p_day+1)::timestamp at time zone 'Europe/Stockholm' else (p_day+p_end) at time zone 'Europe/Stockholm' end;
 -- Reject nonexistent wall times at the spring DST transition rather than silently moving them.
 if not p_all_day and ((s at time zone 'Europe/Stockholm')::time<>p_start or (e at time zone 'Europe/Stockholm')::time<>p_end) then raise exception 'Tiden finns inte vid omställning till sommartid.';end if;
 perform 1 from public.staff_profiles where user_id=auth.uid() for update;
 insert into public.staff_unavailability(staff_user_id,starts_at,ends_at,all_day) values(auth.uid(),s,e,p_all_day) returning id into result;return result;
end $$;
create function public.staff_delete_unavailability(p_id uuid) returns void language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if not private.is_active_staff() then raise exception 'Active staff account required';end if;
 perform 1 from public.staff_profiles where user_id=auth.uid() for update;
 delete from public.staff_unavailability where id=p_id and staff_user_id=auth.uid();
 if not found then raise exception 'Blockeringen hittades inte.';end if;
end $$;
create function public.staff_confirm_assignment(p_assignment_id uuid,p_version bigint) returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare a public.staff_job_assignments;j public.staff_jobs;begin
 if not private.is_active_staff() then raise exception 'Active staff account required';end if;
 select j0.* into j from public.staff_jobs j0 join public.staff_job_assignments a0 on a0.job_id=j0.id where a0.id=p_assignment_id for update of j0;
 select * into a from public.staff_job_assignments where id=p_assignment_id and staff_user_id=auth.uid() and status in ('assigned','claimed') for update;
 if not found or j.status in ('cancelled','completed') then raise exception 'Passet kan inte bekräftas.';end if;
 if p_version is distinct from a.schedule_version or p_version<>j.schedule_version then raise exception 'Tiden har ändrats. Läs den nya tiden och bekräfta igen.' using errcode='40001';end if;
 update public.staff_job_assignments set confirmed_at=coalesce(confirmed_at,now()) where id=a.id;
 update public.staff_assignment_versions set confirmed_at=coalesce(confirmed_at,now()),confirmed_by=auth.uid() where assignment_id=a.id and schedule_version=p_version;
 update public.staff_notifications set read_at=coalesce(read_at,now()) where assignment_id=a.id and schedule_version=p_version and recipient=auth.uid();
end $$;
create function public.admin_update_staff_schedule(p_job_id uuid,p_version bigint,p_day date,p_start time,p_minutes integer) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
declare s timestamptz;begin
 if not private.is_booking_admin_aal2() then raise exception 'Admin AAL2 required';end if;
 if p_day is null or p_start is null or p_minutes is null or p_minutes not between 1 and 1440 then raise exception 'Ange datum, tid och 1–1440 minuter.';end if;
 s:=(p_day+p_start) at time zone 'Europe/Stockholm';
 if (s at time zone 'Europe/Stockholm')::time<>p_start then raise exception 'Tiden finns inte vid omställning till sommartid.';end if;
 update public.staff_jobs set scheduled_start=s,estimated_minutes=p_minutes,claim_release_deadline=s-interval '24 hours' where id=p_job_id and schedule_version=p_version and status not in ('completed','cancelled');
 if not found then raise exception 'Passet har ändrats. Uppdatera planeringen.' using errcode='40001';end if;
end $$;

-- Persistent in-app notifications, following ADM-03's unique event/version model.
-- Also callable by pg_cron without a browser session. No external delivery side effect.
create function private.staff_refresh_reminders() returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare a record;begin
 for a in select x.* from public.staff_job_assignments x join public.staff_jobs j on j.id=x.job_id
 where x.status in ('assigned','claimed') and x.confirmed_at is null and j.status not in ('completed','cancelled')
 and x.confirmation_requested_at<=now()-interval '24 hours' order by x.id for update of x loop
 if a.reminder_at is null then
 insert into public.staff_notifications(assignment_id,schedule_version,recipient,kind) values(a.id,a.schedule_version,a.staff_user_id,'reminder') on conflict do nothing;
 update public.staff_job_assignments set reminder_at=now() where id=a.id;end if;
 if a.flagged_at is null and a.confirmation_requested_at<=now()-interval '48 hours' then
 insert into public.staff_notifications(assignment_id,schedule_version,kind) values(a.id,a.schedule_version,'escalated') on conflict do nothing;
 update public.staff_job_assignments set flagged_at=now() where id=a.id;end if;
 end loop;
end $$;

create function public.staff_planning() returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare planner boolean:=private.is_booking_admin_aal2();s timestamptz:=((now() at time zone 'Europe/Stockholm')::date)::timestamp at time zone 'Europe/Stockholm';e timestamptz;begin
 if not planner and not private.is_active_staff() then raise exception 'Active staff account required';end if;
 e:=(((now() at time zone 'Europe/Stockholm')::date)+56)::timestamp at time zone 'Europe/Stockholm';
 perform private.staff_refresh_reminders();
 return jsonb_build_object('planner',planner,'today',(s at time zone 'Europe/Stockholm')::date,'userId',auth.uid(),
 'staff',coalesce((select jsonb_agg(jsonb_build_object('user_id',user_id,'display_name',display_name)) from public.staff_profiles where status='active' and (planner or user_id=auth.uid())),'[]'),
 'blocks',coalesce((select jsonb_agg(to_jsonb(b)) from public.staff_unavailability b where ends_at>s and starts_at<e and (planner or staff_user_id=auth.uid())),'[]'),
 'jobs',coalesce((select jsonb_agg(jsonb_build_object('id',j.id,'scheduled_start',j.scheduled_start,'estimated_minutes',j.estimated_minutes,'required_staff',j.required_staff,'status',j.status,'service_label',j.service_label,'schedule_version',j.schedule_version)) from public.staff_jobs j
 where j.scheduled_start<e and j.scheduled_start+make_interval(mins=>coalesce(j.estimated_minutes,1440))>s and (planner or exists(select 1 from public.staff_job_assignments a where a.job_id=j.id and a.staff_user_id=auth.uid() and a.status in ('claimed','assigned','completed')))),'[]'),
 'assignments',coalesce((select jsonb_agg(to_jsonb(a)||jsonb_build_object('conflict',exists(select 1 from public.staff_unavailability b where b.staff_user_id=a.staff_user_id and tstzrange(b.starts_at,b.ends_at,'[)') && tstzrange(j.scheduled_start,j.scheduled_start+make_interval(mins=>j.estimated_minutes),'[)')))) from public.staff_job_assignments a join public.staff_jobs j on j.id=a.job_id where j.scheduled_start<e and j.scheduled_start+make_interval(mins=>coalesce(j.estimated_minutes,1440))>s and a.status in ('assigned','claimed','completed') and (planner or a.staff_user_id=auth.uid())),'[]'),
 'notifications',coalesce((select jsonb_agg(to_jsonb(n)||jsonb_build_object('job_id',a.job_id,'scheduled_start',j.scheduled_start)) from public.staff_notifications n join public.staff_job_assignments a on a.id=n.assignment_id join public.staff_jobs j on j.id=a.job_id where n.read_at is null and a.status in ('assigned','claimed') and n.schedule_version=a.schedule_version and j.status not in ('completed','cancelled') and (n.recipient=auth.uid() or (planner and n.recipient is null)) and (a.confirmed_at is null or n.kind in ('assigned','changed'))),'[]'));
end $$;

-- Preserve already-existing active assignments, request a first explicit acknowledgement.
insert into public.staff_assignment_versions(assignment_id,schedule_version,scheduled_start,estimated_minutes,requested_at)
 select a.id,a.schedule_version,j.scheduled_start,j.estimated_minutes,a.confirmation_requested_at from public.staff_job_assignments a join public.staff_jobs j on j.id=a.job_id where a.status in ('assigned','claimed');
insert into public.staff_notifications(assignment_id,schedule_version,recipient,kind)
 select a.id,a.schedule_version,a.staff_user_id,'assigned' from public.staff_job_assignments a join public.staff_jobs j on j.id=a.job_id where a.status in ('assigned','claimed') and j.status not in ('completed','cancelled') and j.scheduled_start>now();

do $$ declare f record;begin
 for f in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace where (n.nspname='private' and p.proname in ('staff_assignment_guard','staff_assignment_notice','staff_schedule_guard','staff_schedule_changed','staff_refresh_reminders')) or (n.nspname='public' and p.proname in ('staff_save_unavailability','staff_delete_unavailability','staff_confirm_assignment','admin_update_staff_schedule','staff_planning')) loop
 execute format('revoke all on function %s from public,anon,authenticated',f.signature);
 if f.signature::text not like 'private.%' then execute format('grant execute on function %s to authenticated',f.signature);end if;
 end loop;
end $$;
-- pg_cron is optional locally. Hosted installation schedules reminders every 5 minutes.
do $$ begin
 if exists(select 1 from pg_extension where extname='pg_cron') then
 perform cron.schedule('adm07-staff-reminders','*/5 * * * *','select private.staff_refresh_reminders()');
 end if;
end $$;

-- Extend the existing job details without changing customer-data scoping.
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


-- Include confirmation status in all existing job lists, even outside the 8-week editor.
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
  my_confirmed_at timestamptz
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
    assignment.confirmed_at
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

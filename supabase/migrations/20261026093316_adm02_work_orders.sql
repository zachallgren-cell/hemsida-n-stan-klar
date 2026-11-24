-- ADM-02: additive work orders. No capacity, price, payment or RUT changes.
alter table public.bookings add column if not exists customer_practical jsonb;
-- New fields are server-written; existing column-level booking grants stay intact.

create table public.booking_work_orders (
 booking_id text primary key,
 revision integer not null default 1,
 practical_override jsonb not null default '{}',
 method text, equipment text, caution text, planning_note text,
 planned_people integer check(planned_people between 1 and 20),
 manual_minutes integer check(manual_minutes between 1 and 1440),
 travel_minutes integer check(travel_minutes between 0 and 1440),
 packing_minutes integer check(packing_minutes between 0 and 1440),
 system_estimate jsonb,
 reviewed_at timestamptz, reviewed_by uuid references auth.users(id),
 review_comment text,
 created_at timestamptz not null default now()
);
create table public.work_order_history (
 id bigint generated always as identity primary key,
 booking_id text not null references public.booking_work_orders(booking_id),
 revision integer not null, kind text not null,
 actor_id uuid references auth.users(id), actor_label text not null,
 details jsonb not null default '{}', created_at timestamptz not null default now()
);
create index on public.work_order_history(booking_id,id);
create table public.work_order_photos (
 id uuid primary key, booking_id text not null references public.booking_work_orders(booking_id),
 object_path text not null unique,
 source text not null check(source in ('customer','staff')),
 uploaded_by uuid references auth.users(id), uploader_label text not null,
 mime_type text not null check(mime_type in ('image/jpeg','image/png','image/webp')),
 byte_size integer not null check(byte_size between 1 and 5242880),
 created_at timestamptz not null default now()
);
create index on public.work_order_photos(booking_id);
-- Exact scope and housing match: incomplete rules never produce a guessed estimate.
create table public.work_order_time_rules (
 id uuid primary key default gen_random_uuid(),
 housing_type text not null, service_scope text not null,
 regular_person_minutes numeric not null check(regular_person_minutes > 0 and regular_person_minutes <= 1440),
 muntins_person_minutes numeric not null check(muntins_person_minutes > 0 and muntins_person_minutes <= 1440),
 fixed_person_minutes numeric not null check(fixed_person_minutes >= 0 and fixed_person_minutes <= 1440),
 updated_at timestamptz not null default now(), updated_by uuid references auth.users(id),
 unique(housing_type,service_scope)
);
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
 values('work-order-photos','work-order-photos',false,5242880,array['image/jpeg','image/png','image/webp']);
-- Deny direct access even if an unrelated permissive Storage policy is added later.
create policy work_order_photos_no_direct_access on storage.objects as restrictive
 for all to anon,authenticated using(bucket_id <> 'work-order-photos') with check(bucket_id <> 'work-order-photos');
-- Upload and short-lived signing go through the checked Edge endpoint.

do $$ declare t text; begin
 foreach t in array array['booking_work_orders','work_order_history','work_order_photos','work_order_time_rules'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant all on public.%I to service_role',t);
 end loop;
end $$;
grant usage,select on sequence public.work_order_history_id_seq to service_role;
grant select on public.work_order_time_rules to authenticated;
create policy time_rules_admin on public.work_order_time_rules for select to authenticated using(private.is_booking_admin_aal2());

-- A real account is selected explicitly; never infer Martin from an arbitrary admin.
create table public.work_order_settings (
 singleton boolean primary key default true check(singleton),
 review_admin_user_id uuid references public.admin_users(user_id) on delete set null
);
alter table public.work_order_settings enable row level security;
revoke all on public.work_order_settings from public,anon,authenticated;
insert into public.work_order_settings(singleton) values(true);
-- Reuse an established explicit account mapping if REK-03 is installed.
do $$ begin
 if to_regclass('public.job_application_assignees') is not null then
 execute 'update public.work_order_settings set review_admin_user_id=(select user_id from public.job_application_assignees where label=''Martin'')';
 end if;
end $$;

create function private.work_order_access(p_booking_id text) returns boolean
language sql stable security definer set search_path=pg_catalog,public as $$
 select private.is_booking_admin_aal2() or (private.is_active_staff() and exists(
 select 1 from public.staff_jobs j join public.staff_job_assignments a on a.job_id=j.id
 where j.booking_id=p_booking_id and a.staff_user_id=auth.uid() and a.status in ('assigned','claimed','completed')))
$$;

create function private.work_order_actor(p_actor uuid) returns text
language sql stable security definer set search_path=pg_catalog,public as $$
 select coalesce((select display_name from public.staff_profiles where user_id=p_actor),
 (select email from auth.users where id=p_actor),'Bokningssystem / kundlänk')
$$;

create function private.work_order_notify(p_booking_id text,p_reason text) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
declare b record; c uuid; reviewer uuid; due timestamptz; d date; n integer:=0;
begin
 select * into b from public.bookings where id::text=p_booking_id;
 if not found or b.email is null or btrim(b.email)='' then return; end if;
 insert into public.customers(display_name,email,phone)
 values(left(coalesce(nullif(b.customer_name,''),'Kund'),160),b.email,b.phone)
 on conflict (lower(btrim(email))) where email is not null and btrim(email)<>'' do nothing;
 select id into c from public.customers where lower(btrim(email))=lower(btrim(b.email));
 d:=(now() at time zone 'Europe/Stockholm')::date;
 while n<2 loop d:=d+1; if extract(isodow from d)<6 then n:=n+1; end if; end loop;
 due:=least((d+time '17:00') at time zone 'Europe/Stockholm',
 (b.booking_date::date+coalesce(b.booking_time::time,time '09:00')) at time zone 'Europe/Stockholm');
 select review_admin_user_id into reviewer from public.work_order_settings where singleton;
 insert into public.follow_up_tasks(customer_id,booking_id,reason,recommended_action,due_at,idempotency_key,assigned_admin_user_id)
 values(c,p_booking_id,'ADM-02: '||p_reason,'Martin: granska bokningen före utförande och inom två arbetsdagar.',due,'adm02-review-booking-'||p_booking_id,reviewer)
 on conflict(idempotency_key) where idempotency_key is not null do update
 set assigned_admin_user_id=excluded.assigned_admin_user_id,reason=excluded.reason,due_at=least(public.follow_up_tasks.due_at,excluded.due_at),
 status='open',completed_at=null,completed_by=null,updated_at=now();
end $$;

create function private.work_order_booking_changed() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare before_data jsonb; after_data jsonb; k text; r integer;
begin
 insert into public.booking_work_orders(booking_id) values(new.id::text) on conflict do nothing;
 if tg_op='INSERT' then perform private.work_order_notify(new.id::text,'Ny bokning'); return new; end if;
 before_data:='{}'; after_data:='{}';
 foreach k in array array['housing_type','window_count','addons','service_scope','transport_type','sea_miles','coordinates','message','customer_practical','booking_date','booking_time','address','postal_code'] loop
 if (to_jsonb(old)->k) is distinct from (to_jsonb(new)->k) then
 before_data:=before_data||jsonb_build_object(k,to_jsonb(old)->k);
 after_data:=after_data||jsonb_build_object(k,to_jsonb(new)->k);
 end if; end loop;
 if after_data<>'{}' then
 update public.booking_work_orders set revision=revision+1,reviewed_at=null,reviewed_by=null,review_comment=null,
 system_estimate=case when after_data ?| array['housing_type','window_count','addons','service_scope'] then null else system_estimate end
 where booking_id=new.id::text returning revision into r;
 insert into public.work_order_history(booking_id,revision,kind,actor_id,actor_label,details)
 values(new.id::text,r,'booking_changed',auth.uid(),private.work_order_actor(auth.uid()),jsonb_build_object('before',before_data,'after',after_data));
 perform private.work_order_notify(new.id::text,'Ändrade bokningsuppgifter');
 end if;
 return new;
end $$;
create trigger adm02_booking_changed after insert or update on public.bookings for each row execute function private.work_order_booking_changed();
-- Preserve old data; no invented practical answers, duration or reviewer.
insert into public.booking_work_orders(booking_id) select id::text from public.bookings on conflict do nothing;

create function public.work_order_get(p_booking_id text) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare b jsonb; w jsonb; result jsonb;
begin
 if not coalesce(private.work_order_access(p_booking_id),false) then raise exception 'Arbetsordern är inte tillgänglig' using errcode='42501'; end if;
 select jsonb_build_object('customer_name',customer_name,'phone',phone,'email',email,'address',address,'postal_code',postal_code,
 'booking_date',booking_date,'booking_time',booking_time,'price',price,'housing_type',housing_type,'window_count',window_count,
 'addons',addons,'service_scope',service_scope,'transport_type',transport_type,'sea_miles',sea_miles,'coordinates',coordinates,
 'message',message,'internal_note',internal_note,'customer_practical',customer_practical) into b from public.bookings where id::text=p_booking_id;
 select to_jsonb(o) into w from public.booking_work_orders o where booking_id=p_booking_id;
 result:=jsonb_build_object('booking',b,'order',w,'isAdmin',private.is_booking_admin_aal2(),
 'staffJobId',(select id from public.staff_jobs where booking_id=p_booking_id),
 'staff',coalesce((select jsonb_agg(jsonb_build_object('name',s.display_name,'id',s.user_id)) from public.staff_job_assignments a join public.staff_jobs j on j.id=a.job_id join public.staff_profiles s on s.user_id=a.staff_user_id where j.booking_id=p_booking_id and a.status in ('assigned','claimed','completed')),'[]'),
 'photos',coalesce((select jsonb_agg(to_jsonb(p) order by p.created_at) from public.work_order_photos p where booking_id=p_booking_id),'[]'),
 'history',coalesce((select jsonb_agg(to_jsonb(h) order by h.id desc) from public.work_order_history h where booking_id=p_booking_id),'[]'));
 return result;
end $$;

create function public.work_order_save(p_booking_id text,p_revision integer,p_data jsonb,p_review boolean default false) returns jsonb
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
 update public.staff_jobs set required_staff=coalesce(people,required_staff),estimated_minutes=coalesce(mins,(proposal->>'onsite_minutes')::integer) where id=j;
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

-- Existing staffing default was an unverified 180 minutes. New unknown values stay null.
alter table public.staff_jobs alter column estimated_minutes drop not null;
alter table public.staff_jobs alter column estimated_minutes drop default;
alter table public.staff_jobs drop constraint staff_jobs_estimated_minutes_check;
alter table public.staff_jobs add constraint staff_jobs_estimated_minutes_check check(estimated_minutes between 1 and 1440);
-- Existing manually entered durations remain untouched.

create function public.work_order_set_time_rule(p_housing text,p_scope text,p_regular numeric,p_muntins numeric,p_fixed numeric) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if not private.is_booking_admin_aal2() then raise exception 'Admin AAL2 krävs' using errcode='42501'; end if;
 if p_housing not in ('En våning','Två våningar','Lägenhet – fönstren öppnas inåt','Lägenhet – fönstren öppnas utåt') or p_scope not in ('Endast utvändig','Invändig + utvändig','Fyrsidiga fönster') then raise exception 'Ogiltigt regelval'; end if;
 insert into public.work_order_time_rules(housing_type,service_scope,regular_person_minutes,muntins_person_minutes,fixed_person_minutes,updated_by)
 values(p_housing,p_scope,p_regular,p_muntins,p_fixed,auth.uid()) on conflict(housing_type,service_scope) do update
 set regular_person_minutes=excluded.regular_person_minutes,muntins_person_minutes=excluded.muntins_person_minutes,fixed_person_minutes=excluded.fixed_person_minutes,updated_at=now(),updated_by=auth.uid();
 insert into public.admin_activity_log(actor_user_id,action,object_type,object_id,new_value) values(auth.uid(),'adm02_time_rule','work_order_time_rules',p_housing||'/'||p_scope,jsonb_build_object('regular',p_regular,'muntins',p_muntins,'fixed',p_fixed));
end $$;

create function public.work_order_record_photo(p_id uuid,p_booking_id text,p_source text,p_actor uuid,p_hash text,p_mime text,p_bytes integer) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
declare label text; r integer;
begin
 -- Only the Edge service role can call this function; it checks bytes before Storage upload.
 perform 1 from public.booking_work_orders where booking_id=p_booking_id for update;
 if p_source='customer' then
 if not exists(select 1 from public.bookings where id::text=p_booking_id and management_token_hash=p_hash and management_token_expires_at>now() and status::text not in ('cancelled','expired')) then raise exception 'Ogiltig kundlänk' using errcode='42501'; end if;
 select coalesce(nullif(customer_name,''),'Kund')||' (kund)' into label from public.bookings where id::text=p_booking_id;
 elsif p_source='staff' then
 if p_actor is null or not (exists(select 1 from public.admin_users where user_id=p_actor) or exists(select 1 from public.staff_profiles s join public.staff_job_assignments a on a.staff_user_id=s.user_id join public.staff_jobs j on j.id=a.job_id where s.user_id=p_actor and s.status='active' and j.booking_id=p_booking_id and a.status in ('claimed','assigned','completed'))) then raise exception 'Otillåten uppladdare' using errcode='42501'; end if;
 label:=private.work_order_actor(p_actor);
 else raise exception 'Ogiltig bildkälla'; end if;
 if exists(select 1 from public.work_order_photos where id=p_id and booking_id=p_booking_id) then return; end if;
 if (select count(*) from public.work_order_photos where booking_id=p_booking_id)>=40 then raise exception 'Högst 40 bilder per jobb'; end if;
 insert into public.work_order_photos(id,booking_id,object_path,source,uploaded_by,uploader_label,mime_type,byte_size)
 values(p_id,p_booking_id,p_booking_id||'/'||p_id,p_source,p_actor,label,p_mime,p_bytes);
 update public.booking_work_orders set revision=revision+case when p_source='customer' then 1 else 0 end,
 reviewed_at=case when p_source='customer' then null else reviewed_at end,
 reviewed_by=case when p_source='customer' then null else reviewed_by end,
 review_comment=case when p_source='customer' then null else review_comment end
 where booking_id=p_booking_id returning revision into r;
 insert into public.work_order_history(booking_id,revision,kind,actor_id,actor_label,details) values(p_booking_id,r,'photo_'||p_source,p_actor,label,jsonb_build_object('photo_id',p_id));
 if p_source='customer' then perform private.work_order_notify(p_booking_id,'Ny kundbild'); end if;
end $$;

-- Queue also includes historical unreviewed orders, without inventing review history.
create function public.work_order_review_queue() returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if not private.is_booking_admin_aal2() then raise exception 'Admin AAL2 krävs' using errcode='42501'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('booking_id',o.booking_id,'name',b.customer_name,'date',b.booking_date,'reviewed_at',o.reviewed_at,'due_at',f.due_at) order by b.booking_date) from public.booking_work_orders o join public.bookings b on b.id::text=o.booking_id left join public.follow_up_tasks f on f.idempotency_key='adm02-review-booking-'||o.booking_id where b.status::text not in ('cancelled','expired','completed')),'[]');
end $$;

revoke all on function private.work_order_access(text),private.work_order_actor(uuid),private.work_order_notify(text,text),private.work_order_booking_changed() from public,anon,authenticated;
revoke all on function public.work_order_get(text),public.work_order_save(text,integer,jsonb,boolean),public.work_order_set_time_rule(text,text,numeric,numeric,numeric),public.work_order_review_queue(),public.work_order_record_photo(uuid,text,text,uuid,text,text,integer) from public,anon,authenticated;
grant execute on function public.work_order_get(text),public.work_order_save(text,integer,jsonb,boolean),public.work_order_set_time_rule(text,text,numeric,numeric,numeric),public.work_order_review_queue() to authenticated;
grant execute on function public.work_order_record_photo(uuid,text,text,uuid,text,text,integer) to service_role;

create or replace function public.admin_upsert_staff_job_from_booking(
  p_booking_id text,
  p_scheduled_start timestamp with time zone default null,
  p_estimated_minutes integer default null,
  p_required_staff integer default 1,
  p_checklist_template_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $$
declare
  booking_record record;
  target_job_id uuid;
  gross_ore bigint;
  target_start timestamp with time zone;
begin
  if not private.is_booking_admin_aal2() then raise exception 'Admin AAL2 required'; end if;
  if p_booking_id is null or btrim(p_booking_id) = '' then raise exception 'Booking id required'; end if;
  if p_estimated_minutes not between 1 and 1440 then raise exception 'Invalid estimated minutes'; end if;
  if p_required_staff not between 1 and 20 then raise exception 'Invalid required staff'; end if;

  select * into booking_record from public.bookings where id::text = p_booking_id limit 1;
  if not found then raise exception 'Booking not found'; end if;
  if lower(coalesce(booking_record.status::text, '')) in ('cancelled', 'expired', 'awaiting_confirmation') then
    raise exception 'Booking is not ready for staffing';
  end if;

  target_start := coalesce(
    p_scheduled_start,
    (booking_record.booking_date::date + coalesce(booking_record.booking_time::time, time '09:00')) at time zone 'Europe/Stockholm'
  );
  gross_ore := greatest(0, round(coalesce(
    booking_record.price_before_rut::numeric,
    case when booking_record.labor_cost_before_rut is not null
      then booking_record.labor_cost_before_rut::numeric
        + coalesce(booking_record.material_cost, 0)::numeric
        + coalesce(booking_record.transport_cost, 0)::numeric
      else null end,
    nullif(booking_record.price::text, '')::numeric,
    0
  ) * 100)::bigint);

  insert into public.staff_jobs (
    booking_id, checklist_template_id, scheduled_start, estimated_minutes, required_staff,
    claim_release_deadline, status, service_label, housing_type, service_scope,
    window_count, area_label, customer_name, customer_phone, customer_email,
    address, postal_code, practical_note, price_including_vat_ore,
    commission_base_ex_vat_ore, commission_rate_basis_points, created_by
  ) values (
    p_booking_id, p_checklist_template_id, target_start, p_estimated_minutes, p_required_staff,
    target_start - interval '24 hours', 'open',
    coalesce(nullif(concat_ws(' · ', booking_record.service_scope, booking_record.housing_type), ''), 'Fönsterputs'),
    booking_record.housing_type, booking_record.service_scope, booking_record.window_count,
    coalesce(booking_record.postal_code, 'Område ej angivet'), booking_record.customer_name,
    booking_record.phone, booking_record.email, booking_record.address, booking_record.postal_code,
    booking_record.internal_note, gross_ore,
    round(gross_ore::numeric * 10000 / 12500)::bigint, 2000, auth.uid()
  )
  on conflict (booking_id) do update set
    checklist_template_id = coalesce(excluded.checklist_template_id, public.staff_jobs.checklist_template_id),
    scheduled_start = excluded.scheduled_start,
    estimated_minutes = excluded.estimated_minutes,
    required_staff = excluded.required_staff,
    claim_release_deadline = excluded.claim_release_deadline,
    service_label = excluded.service_label,
    housing_type = excluded.housing_type,
    service_scope = excluded.service_scope,
    window_count = excluded.window_count,
    area_label = excluded.area_label,
    customer_name = excluded.customer_name,
    customer_phone = excluded.customer_phone,
    customer_email = excluded.customer_email,
    address = excluded.address,
    postal_code = excluded.postal_code,
    practical_note = excluded.practical_note,
    price_including_vat_ore = excluded.price_including_vat_ore,
    commission_base_ex_vat_ore = excluded.commission_base_ex_vat_ore,
    updated_at = now()
  returning id into target_job_id;

  perform private.snapshot_staff_job_checklist(target_job_id);
  perform private.recalculate_staff_job_commissions(target_job_id);
  insert into public.staff_job_events (job_id, actor_user_id, event_type, summary)
  values (target_job_id, auth.uid(), 'job_synced', 'Passet skapades eller uppdaterades från bokningen.');
  return target_job_id;
end;
$$;


create function public.work_order_get_for_job(p_job_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare b text; begin
 select booking_id into b from public.staff_jobs where id=p_job_id;
 return public.work_order_get(b);
end $$;
revoke all on function public.work_order_get_for_job(uuid) from public,anon;
grant execute on function public.work_order_get_for_job(uuid) to authenticated;

-- Keep the established workforce editor and this work order consistent.
create function private.work_order_staff_plan_changed() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare o public.booking_work_orders; r integer;
begin
 select * into o from public.booking_work_orders where booking_id=new.booking_id for update;
 if not found then return new; end if;
 if new.required_staff<(select count(*) from public.staff_job_assignments where job_id=new.id and status in ('claimed','assigned','completed')) then raise exception 'Frigör tilldelad personal innan planerat antal minskas'; end if;
 if new.required_staff is distinct from o.planned_people or new.estimated_minutes is distinct from coalesce(o.manual_minutes,(o.system_estimate->>'onsite_minutes')::integer) then
 update public.booking_work_orders set planned_people=new.required_staff,
 manual_minutes=case when new.estimated_minutes is distinct from coalesce(o.manual_minutes,(o.system_estimate->>'onsite_minutes')::integer) then new.estimated_minutes else manual_minutes end,
 system_estimate=case when new.required_staff is distinct from o.planned_people then null else system_estimate end,
 revision=revision+1 where booking_id=new.booking_id returning revision into r;
 insert into public.work_order_history(booking_id,revision,kind,actor_id,actor_label,details)
 values(new.booking_id,r,'staff_plan_changed',auth.uid(),private.work_order_actor(auth.uid()),jsonb_build_object('people',new.required_staff,'onsite_minutes',new.estimated_minutes));
 end if;
 return new;
end $$;
revoke all on function private.work_order_staff_plan_changed() from public,anon,authenticated;
create trigger adm02_staff_plan_changed after insert or update of required_staff,estimated_minutes on public.staff_jobs for each row execute function private.work_order_staff_plan_changed();
-- Existing staffing counts are known; the origin of old duration defaults is not.
update public.booking_work_orders o set planned_people=j.required_staff from public.staff_jobs j where j.booking_id=o.booking_id;

create function public.work_order_review_settings(p_reviewer uuid default null,p_save boolean default false) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if not private.is_booking_admin_aal2() then raise exception 'Admin AAL2 krävs' using errcode='42501'; end if;
 if p_save then
 if p_reviewer is null or not exists(select 1 from public.admin_users where user_id=p_reviewer) then raise exception 'Välj ett befintligt adminkonto för Martin'; end if;
 update public.work_order_settings set review_admin_user_id=p_reviewer where singleton;
 update public.follow_up_tasks set assigned_admin_user_id=p_reviewer where idempotency_key like 'adm02-review-booking-%' and status='open';
 insert into public.admin_activity_log(actor_user_id,action,object_type,object_id,new_value) values(auth.uid(),'adm02_reviewer','work_order_settings','true',jsonb_build_object('reviewer',p_reviewer));
 end if;
 return jsonb_build_object('reviewer',(select review_admin_user_id from public.work_order_settings where singleton),
 'admins',(select jsonb_agg(jsonb_build_object('id',a.user_id,'label',coalesce(p.display_name,u.email))) from public.admin_users a join auth.users u on u.id=a.user_id left join public.staff_profiles p on p.user_id=a.user_id));
end $$;
revoke all on function public.work_order_review_settings(uuid,boolean) from public,anon;
grant execute on function public.work_order_review_settings(uuid,boolean) to authenticated;

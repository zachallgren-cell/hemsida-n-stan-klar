-- ADM-03. Reuse the existing admin/MFA gate and configured Zacke/Martin identities.
create table public.inquiries (
 id uuid primary key default gen_random_uuid(),
 customer_id uuid references public.customers(id),
 name text not null check(length(btrim(name)) between 2 and 100),
 email text not null default '' check(length(email)<=254),
 phone text not null default '' check(length(phone)<=30),
 channel text not null check(channel in ('Telefon','Mejl','DM','Annat')),
 request text not null check(length(btrim(request)) between 1 and 5000),
 responsible text not null default 'Zacke' references public.job_application_assignees(label),
 status text not null default 'Ny' check(status in ('Ny','Pågår','Väntar på kund','Bokad','Avslutad')),
 next_step text not null default '' check(length(next_step)<=2000),
 follow_up_date date,
 follow_up_version bigint not null default 1,
 notes text not null default '' check(length(notes)<=10000),
 revision bigint not null default 1,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 check(btrim(email)<>'' or btrim(phone)<>''),
 check(email='' or email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
 check(follow_up_date is null or follow_up_date between date '1900-01-01' and date '2100-12-31')
);
create index inquiries_follow_up_idx on public.inquiries(follow_up_date) where status not in ('Bokad','Avslutad');
alter table public.bookings add column inquiry_id uuid unique references public.inquiries(id);
create table public.inquiry_history (
 id uuid primary key default gen_random_uuid(), inquiry_id uuid not null references public.inquiries(id),
 actor_id uuid references auth.users(id), occurred_at timestamptz not null default now(),
 revision bigint not null, snapshot jsonb not null, unique(inquiry_id,revision)
);
create table public.inquiry_notifications (
 id uuid primary key default gen_random_uuid(), inquiry_id uuid not null references public.inquiries(id),
 recipient text not null references public.job_application_assignees(label), kind text not null check(kind in ('assignment','follow_up')),
 event_version bigint not null, created_at timestamptz not null default now(), read_at timestamptz,
 unique(inquiry_id,recipient,kind,event_version)
);
create index inquiry_notifications_recipient_idx on public.inquiry_notifications(recipient,created_at desc);
-- Booking capabilities never appear in the Data API. One expiring capability per inquiry.
create table private.inquiry_booking_intents (
 inquiry_id uuid primary key references public.inquiries(id), token uuid not null unique default gen_random_uuid(),
 expires_at timestamptz not null default now()+interval '8 hours'
);
revoke all on private.inquiry_booking_intents from public,anon,authenticated;
alter table private.inquiry_booking_intents enable row level security;
alter table public.inquiries enable row level security;
alter table public.inquiry_history enable row level security;
alter table public.inquiry_notifications enable row level security;
revoke all on public.inquiries,public.inquiry_history,public.inquiry_notifications from public,anon,authenticated;
grant select on public.inquiries,public.inquiry_history,public.inquiry_notifications to authenticated;
create policy inquiries_admin_read on public.inquiries for select to authenticated using(private.is_booking_admin());
create policy inquiry_history_admin_read on public.inquiry_history for select to authenticated using(private.is_booking_admin());
create policy inquiry_notifications_own on public.inquiry_notifications for select to authenticated using(
 private.is_booking_admin() and exists(select 1 from public.job_application_assignees a where a.label=recipient and a.user_id=auth.uid())
 and exists(select 1 from public.inquiries i where i.id=inquiry_id and i.responsible=recipient
 and (kind='assignment' or (i.status not in ('Bokad','Avslutad') and i.follow_up_version=event_version))));

create function private.inquiry_audit() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 insert into public.inquiry_history(inquiry_id,actor_id,revision,snapshot) values(new.id,auth.uid(),new.revision,to_jsonb(new));
 if tg_op='INSERT' or new.responsible is distinct from old.responsible then
  insert into public.inquiry_notifications(inquiry_id,recipient,kind,event_version) values(new.id,new.responsible,'assignment',new.revision);
 end if;
 return new;
end $$;
revoke all on function private.inquiry_audit() from public,anon,authenticated;
create trigger inquiry_audit after insert or update on public.inquiries for each row execute function private.inquiry_audit();

create function public.inquiry_save(p_id uuid,p_revision bigint,p_data jsonb) returns public.inquiries
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare oldrow public.inquiries; saved public.inquiries; desired_status text:=p_data->>'status'; owner text:=coalesce(p_data->>'responsible','Zacke');
 linked_customer uuid:=nullif(p_data->>'customer_id','')::uuid; source_booking public.bookings; matches integer;
begin
 if not private.is_booking_admin() then raise exception 'Tvåstegsverifierad admin krävs.' using errcode='42501'; end if;
 if p_id is null or p_revision is null or p_revision<0 or jsonb_typeof(p_data)<>'object' then raise exception 'Ogiltigt ärende eller revision.'; end if;
 if coalesce(p_data->>'follow_up_date','')<>'' and (p_data->>'follow_up_date') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'Ange ett giltigt uppföljningsdatum.'; end if;
 -- Serialize new requests too: a retry with the same client-generated ID returns the saved row.
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
 select * into oldrow from public.inquiries where id=p_id for update;
 if found and p_revision=0 then return oldrow; end if;
 if oldrow.id is not null and oldrow.revision<>p_revision then raise exception 'Ärendet har ändrats. Stäng och öppna det igen för att läsa senaste versionen.' using errcode='40001'; end if;
 if oldrow.id is null and p_revision<>0 then raise exception 'Ärendet finns inte längre.'; end if;
 if desired_status='Bokad' and not exists(select 1 from public.bookings where inquiry_id=p_id) then raise exception 'Skapa och spara en bokning först.'; end if;
 if desired_status not in ('Bokad','Avslutad') and exists(select 1 from public.bookings where inquiry_id=p_id) then raise exception 'Ärendet har redan en sparad bokning.'; end if;
 if owner<>'Zacke' and not exists(select 1 from public.job_application_assignees a join public.admin_users u on u.user_id=a.user_id where a.label=owner) then
  raise exception 'Den ansvariges adminkonto behöver kopplas i befintlig ansvarigkonfiguration.';
 end if;
 -- The current Kunder view is derived from bookings. Materialize its selected card in the existing CRM model.
 if coalesce(p_data->>'booking_customer_id','')<>'' then
  select * into source_booking from public.bookings where id::text=p_data->>'booking_customer_id';
  if not found then raise exception 'Kundens tidigare bokning finns inte längre.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(coalesce(nullif(lower(btrim(source_booking.email)),''),nullif(btrim(source_booking.phone),''),source_booking.id::text),1));
  select count(*),(array_agg(id))[1] into matches,linked_customer from public.customers
   where (nullif(btrim(source_booking.email),'') is not null and lower(btrim(email))=lower(btrim(source_booking.email)))
   or (nullif(btrim(source_booking.email),'') is null and nullif(btrim(source_booking.phone),'') is not null and phone=source_booking.phone);
  if matches>1 then raise exception 'Flera kundkort matchar. Välj det befintliga kortet direkt.'; end if;
  if linked_customer is null then
   insert into public.customers(display_name,email,phone) values(source_booking.customer_name,nullif(btrim(source_booking.email),''),nullif(btrim(source_booking.phone),''))
   on conflict(lower(btrim(email))) where email is not null and btrim(email)<>'' do update set email=customers.email returning id into linked_customer;
  end if;
 end if;
 insert into public.inquiries(id,customer_id,name,email,phone,channel,request,responsible,status,next_step,follow_up_date,notes)
 values(p_id,linked_customer,btrim(p_data->>'name'),btrim(coalesce(p_data->>'email','')),btrim(coalesce(p_data->>'phone','')),p_data->>'channel',btrim(p_data->>'request'),owner,desired_status,coalesce(p_data->>'next_step',''),nullif(p_data->>'follow_up_date','')::date,coalesce(p_data->>'notes',''))
 on conflict(id) do update set customer_id=excluded.customer_id,name=excluded.name,email=excluded.email,phone=excluded.phone,channel=excluded.channel,request=excluded.request,responsible=excluded.responsible,status=excluded.status,next_step=excluded.next_step,follow_up_date=excluded.follow_up_date,notes=excluded.notes,revision=inquiries.revision+1,updated_at=now(),
 follow_up_version=inquiries.follow_up_version+case when inquiries.follow_up_date is distinct from excluded.follow_up_date or inquiries.responsible<>excluded.responsible or ((inquiries.status in ('Bokad','Avslutad')) is distinct from (excluded.status in ('Bokad','Avslutad'))) then 1 else 0 end
 returning * into saved;
 return saved;
end $$;
revoke all on function public.inquiry_save(uuid,bigint,jsonb) from public,anon;
grant execute on function public.inquiry_save(uuid,bigint,jsonb) to authenticated;

create function public.inquiry_refresh_notifications() returns void language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 if not private.is_booking_admin() then raise exception 'Tvåstegsverifierad admin krävs.' using errcode='42501'; end if;
 -- Shared row locks serialize reminder creation with handover/closing/booking.
 perform 1 from public.inquiries where status not in ('Bokad','Avslutad') and follow_up_date<=(now() at time zone 'Europe/Stockholm')::date for share;
 insert into public.inquiry_notifications(inquiry_id,recipient,kind,event_version)
 select id,responsible,'follow_up',follow_up_version from public.inquiries
 where status not in ('Bokad','Avslutad') and follow_up_date<=(now() at time zone 'Europe/Stockholm')::date
 on conflict do nothing;
end $$;
revoke all on function public.inquiry_refresh_notifications() from public,anon;
grant execute on function public.inquiry_refresh_notifications() to authenticated;
create function public.inquiry_read_notification(p_id uuid) returns void language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 if not private.is_booking_admin() then raise exception 'Tvåstegsverifierad admin krävs.' using errcode='42501'; end if;
 update public.inquiry_notifications n set read_at=coalesce(read_at,now()) where id=p_id and exists(select 1 from public.job_application_assignees a where a.label=n.recipient and a.user_id=auth.uid());
end $$;
revoke all on function public.inquiry_read_notification(uuid) from public,anon;
grant execute on function public.inquiry_read_notification(uuid) to authenticated;

create function public.inquiry_prepare_booking(p_id uuid) returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare i public.inquiries; intent private.inquiry_booking_intents;
begin
 if not private.is_booking_admin() then raise exception 'Tvåstegsverifierad admin krävs.' using errcode='42501'; end if;
 select * into i from public.inquiries where id=p_id for update;
 if not found or i.status in ('Bokad','Avslutad') then raise exception 'Ärendet är bokat eller avslutat.'; end if;
 insert into private.inquiry_booking_intents(inquiry_id) values(p_id) on conflict(inquiry_id) do update
 set token=case when inquiry_booking_intents.expires_at<now() then gen_random_uuid() else inquiry_booking_intents.token end,expires_at=now()+interval '8 hours' returning * into intent;
 return jsonb_build_object('token',intent.token,'inquiry',to_jsonb(i));
end $$;
revoke all on function public.inquiry_prepare_booking(uuid) from public,anon;
grant execute on function public.inquiry_prepare_booking(uuid) to authenticated;

-- Only the trusted booking handler may resolve a capability or insert a linked booking.
create function public.inquiry_booking_context(p_token uuid) returns jsonb language sql security definer set search_path=pg_catalog,public,private as $$
 select jsonb_build_object('id',i.id,'status',i.status,'bookingId',(select b.id::text from public.bookings b where b.inquiry_id=i.id))
 from private.inquiry_booking_intents t join public.inquiries i on i.id=t.inquiry_id
 where t.token=p_token and t.expires_at>now() and i.status<>'Avslutad'
$$;
revoke all on function public.inquiry_booking_context(uuid) from public,anon,authenticated;
grant execute on function public.inquiry_booking_context(uuid) to service_role;
create function private.inquiry_link_booking() returns trigger language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare i public.inquiries;
begin
 if new.inquiry_id is null then return new; end if;
 select * into i from public.inquiries where id=new.inquiry_id for update;
 if not found or i.status in ('Bokad','Avslutad') then raise exception 'Ärendet är redan bokat eller avslutat.'; end if;
 update public.inquiries set status='Bokad',revision=revision+1,updated_at=now(),follow_up_version=follow_up_version+1 where id=i.id;
 return new;
end $$;
revoke all on function private.inquiry_link_booking() from public,anon,authenticated;
create trigger inquiry_link_booking before insert on public.bookings for each row execute function private.inquiry_link_booking();

create function private.inquiry_booking_link_immutable() returns trigger language plpgsql set search_path=pg_catalog as $$
begin
 if old.inquiry_id is distinct from new.inquiry_id then raise exception 'Bokningens förfrågningskoppling kan inte ändras.'; end if;
 return new;
end $$;
revoke all on function private.inquiry_booking_link_immutable() from public,anon,authenticated;
create trigger inquiry_booking_link_immutable before update of inquiry_id on public.bookings for each row execute function private.inquiry_booking_link_immutable();

-- Existing create-booking compensates rejected confirmation mail by deleting its
-- unconfirmed booking. Restore the inquiry in that same deletion transaction.
create function private.inquiry_unconfirmed_booking_discarded() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare i public.inquiries; previous_status text;
begin
 if old.inquiry_id is null or old.status<>'awaiting_confirmation' or (to_jsonb(old)->>'email_confirmed_at') is not null then return old; end if;
 select * into i from public.inquiries where id=old.inquiry_id for update;
 if not found or i.status<>'Bokad' then return old; end if;
 select snapshot->>'status' into previous_status from public.inquiry_history
 where inquiry_id=i.id and snapshot->>'status' in ('Ny','Pågår','Väntar på kund') order by revision desc limit 1;
 update public.inquiries set status=coalesce(previous_status,'Pågår'),revision=revision+1,updated_at=now(),follow_up_version=follow_up_version+1 where id=i.id;
 return old;
end $$;
revoke all on function private.inquiry_unconfirmed_booking_discarded() from public,anon,authenticated;
create trigger inquiry_unconfirmed_booking_discarded after delete on public.bookings for each row execute function private.inquiry_unconfirmed_booking_discarded();

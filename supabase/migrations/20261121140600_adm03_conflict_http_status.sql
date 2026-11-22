-- Optimistic revision conflicts are deterministic business errors, not retryable transactions.
-- PT409 returns HTTP 409 without PostgREST serialization retries.
create or replace function public.inquiry_save(p_id uuid,p_revision bigint,p_data jsonb) returns public.inquiries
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
 if oldrow.id is not null and oldrow.revision<>p_revision then raise exception 'Ärendet har ändrats. Stäng och öppna det igen för att läsa senaste versionen.' using errcode='PT409'; end if;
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

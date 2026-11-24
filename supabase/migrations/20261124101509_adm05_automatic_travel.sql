create or replace function private.capacity_fits(p_day date,p_start integer,p_minutes integer,p_address text,p_mode text,p_skip text default '') returns boolean
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare c jsonb:=private.capacity_config(); d public.capacity_days; r record; prev_end integer; prev_address text; travel integer;
 occupied int4multirange:='{}'; gaps jsonb:='[]'; gap jsonb; travel_ok boolean; a integer; z integer; lunch_at integer; lo integer; hi integer;
 route_minutes jsonb; candidate_postal text; prev_postal text; route_key text;
begin
 -- Only the booking server's service-role requests can supply temporary route minutes.
 if nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role' = 'service_role' then
   route_minutes := (current_setting('request.headers',true)::jsonb->>'x-berga-route-minutes')::jsonb;
   candidate_postal := current_setting('request.headers',true)::jsonb->>'x-berga-route-postal';
 end if;
 select * into d from public.capacity_days where day=p_day;
 if not found or not d.is_open or exists(select 1 from public.booking_blocked_dates where blocked_date=p_day) then return false;end if;
 if exists(select 1 from public.booking_invitations where invitation_type='reserved_date' and booking_date=p_day and status='active' and expires_at>now()) then return false;end if;
 lo:=(c->>'start')::integer;hi:=(c->>'end')::integer;
 if p_mode in ('day','two_days') then
 return not exists(select 1 from public.bookings where id::text<>p_skip and status in ('pending','confirmed','awaiting_confirmation') and (booking_date=p_day or capacity_second_date=p_day));
 end if;
 if p_start<lo or p_start+p_minutes>hi or p_minutes<=0 then return false;end if;
 prev_end:=lo;
 for r in
 select * from (
 select case when capacity_mode='block' and capacity_estimate is not null then (extract(epoch from booking_time::time)/60)::integer else lo end as a,
 case when capacity_mode='block' and capacity_estimate is not null then (extract(epoch from booking_time::time)/60)::integer+(capacity_estimate->>'blockMinutes')::integer+(capacity_estimate->>'buffer')::integer else hi end as z,
 address, case when transport_type = 'Fastland' then regexp_replace(postal_code, '[[:space:]]', '', 'g') end as route_postal from public.bookings where id::text<>p_skip and status in ('pending','confirmed','awaiting_confirmation') and (booking_date=p_day or capacity_second_date=p_day)
 union all select p_start,p_start+p_minutes,p_address,candidate_postal) q order by a
 loop
 a:=r.a;z:=r.z;
 if a<prev_end or z>hi then return false;end if;
 if prev_address is not null then
 select minutes into travel from public.capacity_routes where origin=lower(btrim(prev_address)) and destination=lower(btrim(r.address));
 if travel is null and route_minutes is not null and prev_postal is not null and r.route_postal is not null then
   route_key := encode(sha256(convert_to(concat_ws(chr(31),
     lower(btrim(prev_address)), prev_postal, lower(btrim(r.address)), r.route_postal
   ), 'UTF8')), 'hex');
   travel := (route_minutes->>route_key)::integer;
 end if;
 if travel is null or travel not between 0 and 1440 then return false;end if;
 if prev_end+travel>a then return false;end if;
 -- Place travel immediately after preceding buffer. Lunch may use the remaining gap.
 gaps:=gaps||jsonb_build_array(jsonb_build_object('start',prev_end,'end',a,'minutes',travel));
 end if;
 occupied:=occupied+int4multirange(int4range(a,z,'[)'));prev_end:=z;prev_address:=r.address;prev_postal:=r.route_postal;
 end loop;
 for lunch_at in select generate_series(coalesce(d.lunch,(c->>'lunchStart')::integer),coalesce(d.lunch,(c->>'lunchEnd')::integer-(c->>'lunchMinutes')::integer)) loop
 if not (occupied && int4multirange(int4range(lunch_at,lunch_at+(c->>'lunchMinutes')::integer,'[)'))) then
 travel_ok:=true;
 for gap in select * from jsonb_array_elements(gaps) loop
 if lunch_at < (gap->>'end')::integer and lunch_at+30 > (gap->>'start')::integer and
 greatest(lunch_at-(gap->>'start')::integer,(gap->>'end')::integer-lunch_at-30)<(gap->>'minutes')::integer then travel_ok:=false;exit;end if;
 end loop;
 if travel_ok then return true;end if;
 end if;
 end loop;
 return false;
end $$;
revoke all on function private.capacity_fits(date,integer,integer,text,text,text) from public,anon,authenticated;

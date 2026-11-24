-- ADM-05: opt-in pilot. Price fields and historical reservations are never recomputed.
create table public.capacity_models (
 id bigint generated always as identity primary key, created_at timestamptz not null default now(),
 actor uuid references auth.users(id), reason text not null, config jsonb not null
);
create table public.capacity_settings (singleton boolean primary key default true check(singleton), model_id bigint references public.capacity_models(id));
insert into public.capacity_models(reason,config) values('Preliminära testvärden – kräver Martins godkännande',
 '{"enabled":false,"bookingOpen":false,"baseMinutes":20,"heightLimit":1.8,"staff":2,"start":600,"end":1080,"buffer":20,"lunchStart":690,"lunchEnd":840,"lunchMinutes":30,"approved":[],"base":{"Invändig + utvändig":16},"opening":{},"muntins":{},"height":{},"combinations":{},"policies":{}}');
insert into public.capacity_settings(model_id) select id from public.capacity_models;
create table public.capacity_days (
 day date primary key, is_open boolean not null default false, staff integer not null default 2 check(staff between 1 and 20),
 lunch integer check(lunch between 690 and 810), updated_at timestamptz not null default now()
);
-- Directed, address-based verified travel times. No fabricated distance multiplier.
create table public.capacity_routes (
 origin text not null, destination text not null, minutes integer not null check(minutes between 0 and 1440),
 verified_at timestamptz not null default now(), actor uuid references auth.users(id), primary key(origin,destination)
);
create table public.capacity_job_records (
 booking_id text primary key, revision integer not null default 1, manual_minutes numeric check(manual_minutes>0 and manual_minutes<=5760),
 adjustment_reason text, actual_minutes numeric check(actual_minutes>0 and actual_minutes<=5760), actual_staff integer check(actual_staff between 1 and 20),
 performed_groups jsonb, group_measurements jsonb, deviations text, excluded boolean not null default false,
 actor uuid references auth.users(id), updated_at timestamptz not null default now()
);
create table public.capacity_job_history(id bigint generated always as identity primary key, booking_id text not null, snapshot jsonb not null, actor uuid references auth.users(id), created_at timestamptz not null default now());
alter table public.bookings add column window_groups jsonb, add column capacity_mode text check(capacity_mode in ('block','day','two_days')),
 add column capacity_second_date date, add column capacity_estimate jsonb;
alter table public.inquiries add column capacity_request jsonb, add column capacity_assessment jsonb;
do $$ declare t text; begin
 foreach t in array array['capacity_models','capacity_settings','capacity_days','capacity_routes','capacity_job_records','capacity_job_history'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant select on public.%I to authenticated',t);
 execute format('grant all on public.%I to service_role',t);
 execute format('create policy admin_read on public.%I for select to authenticated using(private.is_booking_admin())',t);
 end loop;
end $$;
create function private.capacity_config() returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
 select m.config || jsonb_build_object('version',m.id) from public.capacity_models m join public.capacity_settings s on s.model_id=m.id
$$;
revoke all on function private.capacity_config() from public,anon,authenticated;

-- Pure calculation, also used by preview and the reservation trigger.
create function public.capacity_calculate(p_groups jsonb,p_staff integer,p_config jsonb) returns jsonb
language plpgsql immutable set search_path=pg_catalog as $$
declare g jsonb; k text; v numeric; total numeric:=0; part numeric; raw numeric; combo text; detail jsonb; lines jsonb:='[]'; missing jsonb:='[]'; n integer; idx integer:=0; frame_total integer:=0;
begin
 if p_staff is null or p_staff not between 1 and 20 then raise exception 'Ogiltig bemanning'; end if;
 if p_groups is null or jsonb_typeof(p_groups)<>'array' or jsonb_array_length(p_groups) not between 1 and 30 then
 return jsonb_build_object('missing',jsonb_build_array('Båggrupper saknas'),'groups','[]'::jsonb); end if;
 for g in select * from jsonb_array_elements(p_groups) loop
 idx:=idx+1; n:=(g->>'count')::integer;
 frame_total:=frame_total+coalesce(n,0);
 if frame_total>250 then raise exception 'Högst 250 bågar totalt';end if;
 if n is null or n not between 1 and 250 then raise exception 'Ange 1–250 bågar per grupp'; end if;
 if not coalesce(g->>'scope' in ('Endast utvändig','Invändig + utvändig','Fyrsidiga fönster'),false)
 or not coalesce(g->>'opening' in ('inward','outward','fixed','reversible','unknown'),false)
 or not coalesce(g->>'muntins' in ('yes','no','unknown'),false)
 or not coalesce(g->>'height' in ('below','above','unknown'),false)
 or not coalesce(g->>'access' in ('accessible','customer_home','contact_required','unusual','unknown'),false) then raise exception 'Ogiltiga gruppegenskaper'; end if;
 combo:=concat_ws('|',g->>'scope',g->>'opening',g->>'muntins',g->>'height');
 detail:='{}';part:=0;
 if g->>'access' not in ('accessible','customer_home') then missing:=missing||jsonb_build_array('Grupp '||idx||': åtkomst behöver bedömas'); end if;
 foreach k in array array['opening','muntins','height'] loop
 if g->>k='unknown' then missing:=missing||jsonb_build_array('Grupp '||idx||': '||(case k when 'opening' then 'öppningssätt' when 'muntins' then 'spröjs' else 'höjd' end)||' okänt'); end if;
 end loop;
 if (p_config->'combinations') ? combo and (p_config->'approved') ? ('combination:'||combo) then
 part:=(p_config->'combinations'->>combo)::numeric;detail:=jsonb_build_object('combination',combo,'value',part);
 else
 v:=(p_config->'base'->>(g->>'scope'))::numeric;
 if v is null or not (p_config->'approved') ? ('base:'||(g->>'scope')) then missing:=missing||jsonb_build_array('Grupp '||idx||': godkänd grundputstid saknas');end if;
 part:=coalesce(v,0);detail:=jsonb_build_object('base',v);
 foreach k in array array['opening','muntins','height'] loop
 v:=(p_config->k->>(g->>k))::numeric;
 if v is null or not (p_config->'approved') ? (k||':'||(g->>k)) then missing:=missing||jsonb_build_array('Grupp '||idx||': godkänt värde saknas för '||(case k when 'opening' then 'öppningssätt' when 'muntins' then 'spröjs' else 'höjd' end)||'/'||(g->>k));end if;
 detail:=detail||jsonb_build_object(k,v);part:=part+coalesce(v,0);
 end loop;
 end if;
 if part<=0 then missing:=missing||jsonb_build_array('Grupp '||idx||': ogiltig putstid');end if;
 total:=total+n*part;lines:=lines||jsonb_build_array(jsonb_build_object('group',g,'values',detail,'personMinutesPerFrame',part,'personMinutes',n*part));
 end loop;
 raw:=(p_config->>'baseMinutes')::numeric+total/p_staff;
 return jsonb_build_object('groups',lines,'missing',missing,'personMinutes',case when missing='[]'::jsonb then total end,
 'baseMinutes',p_config->'baseMinutes','staff',p_staff,'rawMinutes',case when missing='[]'::jsonb then raw end,
 'blockMinutes',case when missing='[]'::jsonb then ceil(raw/30)*30 end,'buffer',p_config->'buffer','model',p_config);
end $$;
revoke all on function public.capacity_calculate(jsonb,integer,jsonb) from public,anon;
grant execute on function public.capacity_calculate(jsonb,integer,jsonb) to authenticated,service_role;

-- Occupancy includes buffers. Travel is required in BOTH directions between neighbours.
-- A flexible lunch is searched in all gaps, including unused travel slack.
create function private.capacity_fits(p_day date,p_start integer,p_minutes integer,p_address text,p_mode text,p_skip text default '') returns boolean
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare c jsonb:=private.capacity_config(); d public.capacity_days; r record; prev_end integer; prev_address text; travel integer;
 occupied int4multirange:='{}'; gaps jsonb:='[]'; gap jsonb; travel_ok boolean; a integer; z integer; lunch_at integer; lo integer; hi integer;
begin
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
 address from public.bookings where id::text<>p_skip and status in ('pending','confirmed','awaiting_confirmation') and (booking_date=p_day or capacity_second_date=p_day)
 union all select p_start,p_start+p_minutes,p_address) q order by a
 loop
 a:=r.a;z:=r.z;
 if a<prev_end or z>hi then return false;end if;
 if prev_address is not null then
 select minutes into travel from public.capacity_routes where origin=lower(btrim(prev_address)) and destination=lower(btrim(r.address));
 if travel is null then return false;end if;
 if prev_end+travel>a then return false;end if;
 -- Place travel immediately after preceding buffer. Lunch may use the remaining gap.
 gaps:=gaps||jsonb_build_array(jsonb_build_object('start',prev_end,'end',a,'minutes',travel));
 end if;
 occupied:=occupied+int4multirange(int4range(a,z,'[)'));prev_end:=z;prev_address:=r.address;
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

create function public.capacity_preview(p_groups jsonb,p_day date default null) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare c jsonb:=private.capacity_config(); people integer;
begin
 if not private.is_booking_admin() then raise exception 'Tvåstegsverifierad admin krävs' using errcode='42501';end if;
 select staff into people from public.capacity_days where day=p_day;
 return public.capacity_calculate(p_groups,coalesce(people,(c->>'staff')::integer),c);
end $$;
revoke all on function public.capacity_preview(jsonb,date) from public,anon;
grant execute on function public.capacity_preview(jsonb,date) to authenticated;

create function public.capacity_availability(p_groups jsonb,p_address text,p_scope text,p_mode text,p_from date,p_to date,p_inquiry_token uuid default null) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare c jsonb:=private.capacity_config(); d record; e jsonb; slots jsonb:='[]'; days jsonb:='[]'; pairs jsonb:='[]'; other jsonb; start_at integer; reason jsonb:='[]'; assessment jsonb; allowed_inquiry boolean:=false;
begin
 if not (c->>'enabled')::boolean then return jsonb_build_object('enabled',false,'bookingOpen',false,'heightLimit',c->'heightLimit');end if;
 if p_to<p_from or p_to-p_from>93 or length(p_address)>300 or p_mode not in ('block','day','two_days') then raise exception 'Ogiltig sökning';end if;
 select exists(select 1 from private.inquiry_booking_intents t join public.inquiries i on i.id=t.inquiry_id where t.token=p_inquiry_token and t.expires_at>now() and i.status not in ('Bokad','Avslutad')) into allowed_inquiry;
 select i.capacity_assessment into assessment from private.inquiry_booking_intents t join public.inquiries i on i.id=t.inquiry_id where t.token=p_inquiry_token and t.expires_at>now() and i.status not in ('Bokad','Avslutad');
 if assessment->>'mode'=p_mode then null;
 elsif not coalesce((c->'policies'->p_scope) ? p_mode,false) then reason:=jsonb_build_array('Jobbtypen är inte aktiverad för detta bokningssätt');end if;
 if not coalesce((c->>'bookingOpen')::boolean,false) and not allowed_inquiry then reason:=reason||jsonb_build_array('Direktbokningen är stängd. Skicka förfrågan.');end if;
 if p_address is null or length(btrim(p_address))<5 then reason:=reason||jsonb_build_array('Ange adress innan tider kan kontrolleras');end if;
 for d in select * from public.capacity_days where is_open and day between p_from and p_to order by day loop
 e:=public.capacity_calculate(p_groups,d.staff,c);
 if assessment->>'mode'=p_mode and (assessment->>'minutes')::numeric>0 and p_groups=assessment->'groups' then e:=e||jsonb_build_object('blockMinutes',ceil((assessment->>'minutes')::numeric/30)*30,'missing','[]'::jsonb);end if;
 if e->'missing'<>'[]'::jsonb then reason:=e->'missing';exit;end if;
 if reason='[]'::jsonb and assessment is null and exists(select 1 from jsonb_array_elements(p_groups) g where not coalesce((c->'policies'->(g->>'scope')) ? p_mode,false)) then reason:=jsonb_build_array('En grupps jobbtyp behöver bedömas');end if;
 if reason<>'[]'::jsonb then exit;end if;
 if p_mode='block' then
 for start_at in select generate_series((c->>'start')::integer,(c->>'end')::integer,30) loop
 if private.capacity_fits(d.day,start_at,(e->>'blockMinutes')::integer+(c->>'buffer')::integer,p_address,p_mode) then
 slots:=slots||jsonb_build_array(jsonb_build_object('date',d.day,'time',to_char(time '00:00'+start_at*interval '1 minute','HH24:MI'),'estimate',e));end if;
 end loop;
 elsif (e->>'blockMinutes')::integer <= ((c->>'end')::integer-(c->>'start')::integer-(c->>'lunchMinutes')::integer-(c->>'buffer')::integer)*(case when p_mode='two_days' then 2 else 1 end)
 and private.capacity_fits(d.day,(c->>'start')::integer,1,p_address,p_mode) then days:=days||to_jsonb(d.day);end if;
 end loop;
 if p_mode='two_days' then
 for d in select a.value#>>'{}' as first,b.value#>>'{}' as second from jsonb_array_elements(days) a cross join jsonb_array_elements(days) b where a.value<b.value and (select staff from public.capacity_days where day=(a.value#>>'{}')::date)=(select staff from public.capacity_days where day=(b.value#>>'{}')::date) order by ((b.value#>>'{}')::date-(a.value#>>'{}')::date=1) desc,a.value,b.value loop
 pairs:=pairs||jsonb_build_array(jsonb_build_object('date',d.first,'secondDate',d.second,'time',to_char(time '00:00'+(c->>'start')::integer*interval '1 minute','HH24:MI')));end loop;
 end if;
 return jsonb_build_object('enabled',true,'bookingOpen',coalesce((c->>'bookingOpen')::boolean,false),'heightLimit',c->'heightLimit','missing',reason,'slots',slots,'days',days,'pairs',pairs,'start',c->'start');
end $$;
revoke all on function public.capacity_availability(jsonb,text,text,text,date,date,uuid) from public,authenticated;
grant execute on function public.capacity_availability(jsonb,text,text,text,date,date,uuid) to anon,authenticated,service_role;

create function public.capacity_admin(p_action text,p_data jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare c jsonb; v bigint; saved public.capacity_job_records; oldrecord public.capacity_job_records; target text:=p_data->>'booking_id'; affected jsonb;
begin
 if not private.is_booking_admin() then raise exception 'Tvåstegsverifierad admin krävs' using errcode='42501';end if;
 -- Same mutex as reservations: settings cannot change during final validation.
 perform pg_advisory_xact_lock(506005);
 if p_action='model' then
 c:=p_data->'config';
 if (p_data->>'previous')::bigint is distinct from (select model_id from public.capacity_settings) then raise exception 'Modellen har ändrats. Läs in senaste versionen.' using errcode='40001';end if;
 if jsonb_typeof(c->'enabled')<>'boolean' or jsonb_typeof(c->'bookingOpen')<>'boolean' or jsonb_typeof(c)<>'object' or not (c ?& array['baseMinutes','heightLimit','staff','start','end','buffer','lunchStart','lunchEnd','lunchMinutes','base','opening','muntins','height','combinations','approved','policies','enabled','bookingOpen'])
 or exists(select 1 from unnest(array['baseMinutes','heightLimit','staff','start','end','buffer','lunchStart','lunchEnd','lunchMinutes']) k where jsonb_typeof(c->k) is distinct from 'number')
 or (c->>'baseMinutes')::numeric not between 0 and 240 or (c->>'heightLimit')::numeric not between 0.5 and 10
 or (c->>'staff')::integer not between 1 and 20 or (c->>'start')::integer not between 0 and 1380
 or (c->>'end')::integer not between (c->>'start')::integer+60 and 1440
 or (c->>'buffer')::integer not between 0 and 120 or c->>'lunchStart'<>'690' or c->>'lunchEnd'<>'840' or c->>'lunchMinutes'<>'30'
 or (c->>'start')::integer>690 or (c->>'end')::integer<840 or jsonb_typeof(c->'approved')<>'array' then raise exception 'Ogiltiga modellvärden eller arbetsfönster';end if;
 if exists(select 1 from jsonb_each(c) x where x.key in ('base','opening','muntins','height','combinations') and jsonb_typeof(x.value)<>'object') then raise exception 'Ogiltiga tidsvärden';end if;
 if exists(select 1 from (select value from jsonb_each_text(c->'base') union all select value from jsonb_each_text(c->'opening') union all select value from jsonb_each_text(c->'muntins') union all select value from jsonb_each_text(c->'height') union all select value from jsonb_each_text(c->'combinations')) y where y.value::numeric not between -1440 and 1440) then raise exception 'Ogiltigt tillägg';end if;
 if length(btrim(coalesce(p_data->>'reason','')))<3 then raise exception 'Ange skäl för ändringen';end if;
 insert into public.capacity_models(config,actor,reason) values(c,auth.uid(),p_data->>'reason') returning id into v;
 update public.capacity_settings set model_id=v;
 return jsonb_build_object('version',v);
 elsif p_action='day' then
 insert into public.capacity_days(day,is_open,staff,lunch) values((p_data->>'day')::date,(p_data->>'is_open')::boolean,(p_data->>'staff')::integer,nullif(p_data->>'lunch','')::integer)
 on conflict(day) do update set is_open=excluded.is_open,staff=excluded.staff,lunch=excluded.lunch,updated_at=now();
 select coalesce(jsonb_agg(jsonb_build_object('booking_id',id,'reason','Dagens inställningar ändrade – granska befintlig reserverad tid','reserved',capacity_estimate)), '[]') into affected
 from public.bookings where ((booking_date=(p_data->>'day')::date) or capacity_second_date=(p_data->>'day')::date) and status in ('pending','confirmed','awaiting_confirmation');
 return jsonb_build_object('review',affected);
 elsif p_action='route' then
 if length(btrim(p_data->>'origin'))<5 or length(btrim(p_data->>'destination'))<5 then raise exception 'Ange två fullständiga adresser';end if;
 insert into public.capacity_routes(origin,destination,minutes,actor) values(lower(btrim(p_data->>'origin')),lower(btrim(p_data->>'destination')),(p_data->>'minutes')::integer,auth.uid())
 on conflict(origin,destination) do update set minutes=excluded.minutes,actor=excluded.actor,verified_at=now();return '{}';
 elsif p_action='job' then
 if not exists(select 1 from public.bookings where id::text=target) then raise exception 'Bokningen saknas';end if;
 select * into oldrecord from public.capacity_job_records where booking_id=target for update;
 if coalesce(oldrecord.revision,0)<>(p_data->>'revision')::integer then raise exception 'Jobbet har ändrats. Läs in det igen.' using errcode='40001';end if;
 if nullif(p_data->>'manual_minutes','') is not null and length(btrim(coalesce(p_data->>'adjustment_reason','')))<3 then raise exception 'Ange skäl för jobbjusteringen';end if;
 insert into public.capacity_job_records(booking_id,manual_minutes,adjustment_reason,actual_minutes,actual_staff,performed_groups,group_measurements,deviations,excluded,actor)
 values(target,nullif(p_data->>'manual_minutes','')::numeric,p_data->>'adjustment_reason',nullif(p_data->>'actual_minutes','')::numeric,nullif(p_data->>'actual_staff','')::integer,p_data->'performed_groups',p_data->'group_measurements',p_data->>'deviations',coalesce((p_data->>'excluded')::boolean,false),auth.uid())
 on conflict(booking_id) do update set manual_minutes=excluded.manual_minutes,adjustment_reason=excluded.adjustment_reason,actual_minutes=excluded.actual_minutes,actual_staff=excluded.actual_staff,performed_groups=excluded.performed_groups,group_measurements=excluded.group_measurements,deviations=excluded.deviations,excluded=excluded.excluded,actor=auth.uid(),revision=capacity_job_records.revision+1,updated_at=now() returning * into saved;
 insert into public.capacity_job_history(booking_id,snapshot,actor) values(target,to_jsonb(saved),auth.uid());return to_jsonb(saved);
 elsif p_action='assess' then
 if not coalesce(p_data->'assessment'->>'mode' in ('block','day','two_days'),false) or not coalesce((p_data->'assessment'->>'minutes')::numeric between 1 and 5760,false) or length(btrim(coalesce(p_data->'assessment'->>'reason','')))<3 then raise exception 'Ange bokningssätt, bedömd tid och underlag';end if;
 perform public.capacity_calculate(p_data->'assessment'->'groups',2,private.capacity_config());
 update public.inquiries set capacity_assessment=p_data->'assessment',revision=revision+1,updated_at=now() where id=(p_data->>'id')::uuid and status not in ('Bokad','Avslutad');
 if not found then raise exception 'Förfrågan kan inte bedömas';end if;return '{}';
 else raise exception 'Okänd åtgärd';end if;
end $$;
revoke all on function public.capacity_admin(text,jsonb) from public,anon;
grant execute on function public.capacity_admin(text,jsonb) to authenticated;

create function private.capacity_reserve() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare c jsonb:=private.capacity_config(); e jsonb; people integer; a integer; minutes integer; assessment jsonb; d date; dates date[]; mode text;
begin
 -- Preserve snapshots, even after model approval. Rescheduling checks the original reserved duration.
 if tg_op='UPDATE' and (new.window_groups is distinct from old.window_groups or new.capacity_estimate is distinct from old.capacity_estimate or new.capacity_mode is distinct from old.capacity_mode) then raise exception 'Ursprunglig uppskattning och omfattning är oföränderliga';end if;
 if not (c->>'enabled')::boolean then
 if new.capacity_mode is not null and tg_op='INSERT' then raise exception 'Kapacitetsmodellen är i provläge';end if;
 if new.capacity_mode is null then
 perform pg_advisory_xact_lock(506005);
 if new.status in ('pending','confirmed','awaiting_confirmation') and exists(select 1 from public.bookings b where b.id is distinct from new.id and b.capacity_mode is not null and b.status in ('pending','confirmed','awaiting_confirmation') and (b.booking_date=new.booking_date or b.capacity_second_date=new.booking_date)) then raise exception 'Dagen har en kapacitetsreservation' using errcode='23505';end if;
 return new;end if;
 end if;
 if new.status not in ('pending','confirmed','awaiting_confirmation') then return new;end if;
 if tg_op='UPDATE' and new.booking_date is not distinct from old.booking_date and new.booking_time is not distinct from old.booking_time and new.capacity_second_date is not distinct from old.capacity_second_date and old.status in ('pending','confirmed','awaiting_confirmation') then return new;end if;
 perform pg_advisory_xact_lock(506005);
 c:=private.capacity_config();
 -- Legacy active jobs retain their original data; new direct jobs must carry a mode.
 if new.capacity_mode is null then
 if tg_op='UPDATE' and old.capacity_mode is null then
 if exists(select 1 from public.bookings b where b.id is distinct from new.id and b.status in ('pending','confirmed','awaiting_confirmation') and (b.booking_date=new.booking_date or b.capacity_second_date=new.booking_date)) then raise exception 'Dagen är reserverad' using errcode='23505';end if;
 return new;end if;
 if exists(select 1 from public.booking_invitations where invitation_type='reserved_date' and booking_date=new.booking_date and status='active' and expires_at>now() and lower(email)=lower(new.email)) then return new;end if;
 raise exception 'Välj verifierad kapacitet eller skicka förfrågan' using errcode='23505';end if;
 if not coalesce((c->>'bookingOpen')::boolean,false) and new.inquiry_id is null then raise exception 'Direktbokningen är stängd' using errcode='23505';end if;
 mode:=new.capacity_mode;
 select capacity_assessment into assessment from public.inquiries where id=new.inquiry_id;
 if tg_op='INSERT' then
 select staff into people from public.capacity_days where day=new.booking_date;
 e:=public.capacity_calculate(new.window_groups,coalesce(people,(c->>'staff')::integer),c);
 if assessment is not null and assessment->>'mode'=mode and (assessment->>'minutes')::numeric>0 and new.window_groups=assessment->'groups' then
 e:=e||jsonb_build_object('modelEstimate',e-'model','rawMinutes',(assessment->>'minutes')::numeric,'blockMinutes',ceil((assessment->>'minutes')::numeric/30)*30,'manualAssessment',assessment,'missing','[]'::jsonb);
 elsif e->'missing'<>'[]'::jsonb or not coalesce((c->'policies'->new.service_scope) ? mode,false) or exists(select 1 from jsonb_array_elements(new.window_groups) g where not coalesce((c->'policies'->(g->>'scope')) ? mode,false)) then raise exception 'Jobbet behöver bedömas' using errcode='23505';end if;
 new.capacity_estimate:=e;
 end if;
 e:=new.capacity_estimate;minutes:=(e->>'blockMinutes')::integer+(e->>'buffer')::integer;
 if minutes is null or minutes<=0 then raise exception 'Tidsunderlag saknas';end if;
 a:=(extract(epoch from new.booking_time::time)/60)::integer;
 dates:=array[new.booking_date];
 if mode='two_days' then
 if new.capacity_second_date is null or new.capacity_second_date<=new.booking_date then raise exception 'Välj två olika dagar i ordning';end if;
 dates:=dates||new.capacity_second_date;
 elsif new.capacity_second_date is not null then raise exception 'Andra datumet kräver tvådagarsbokning';end if;
 if mode in ('day','two_days') and ((e->>'blockMinutes')::integer>((c->>'end')::integer-(c->>'start')::integer-30-(c->>'buffer')::integer)*array_length(dates,1) or a<>(c->>'start')::integer) then raise exception 'Jobbet ryms inte inom valt antal dagar';end if;
 foreach d in array dates loop
 if not private.capacity_fits(d,a,minutes,new.address,mode,new.id::text) then raise exception 'Tiden rymmer inte jobb, resa, buffert och lunch. Välj igen.' using errcode='23505';end if;
 if mode='two_days' and (select staff from public.capacity_days where day=d)<>(e->>'staff')::integer then raise exception 'Tvådagarsbokning kräver jämförbar bemanning båda dagarna';end if;
 end loop;
 return new;
end $$;
revoke all on function private.capacity_reserve() from public,anon,authenticated;
create trigger adm05_capacity_reserve before insert or update on public.bookings for each row execute function private.capacity_reserve();
-- The old count limit remains in force in preview mode. Active pilot uses the serialized scheduler.
alter function private.enforce_booking_day_capacity() rename to enforce_booking_day_capacity_legacy;
create function private.enforce_booking_day_capacity() returns trigger language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 if new.capacity_mode is not null then return new;end if;
 -- Equivalent legacy count check, serialized with new reservations.
 perform pg_advisory_xact_lock(506005);
 if new.status in ('pending','confirmed') and new.booking_date>=date '2026-07-15' and
 (select count(*) from public.bookings where booking_date=new.booking_date and status in ('pending','confirmed') and id is distinct from new.id)
 +(select count(*) from public.booking_invitations where invitation_type='reserved_date' and booking_date=new.booking_date and status='active' and expires_at>now())
 >=coalesce((select 1+extra_bookings from public.booking_capacity_overrides where booking_date=new.booking_date),1) then raise exception 'booking_date_unavailable' using errcode='23505';end if;
 return new;
end $$;
-- Existing trigger still references the renamed legacy function; replace it explicitly.
drop trigger if exists enforce_booking_day_capacity on public.bookings;
create trigger enforce_booking_day_capacity before insert or update of booking_date,status on public.bookings for each row execute function private.enforce_booking_day_capacity();
revoke all on function private.enforce_booking_day_capacity() from public,anon,authenticated;

-- Public inquiries use a service-only endpoint with the existing booking rate limiter.
create function public.capacity_submit_inquiry(p_data jsonb) returns uuid language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v uuid;
begin
 insert into public.inquiries(name,email,phone,channel,request,responsible,capacity_request)
 values(p_data->>'name',coalesce(p_data->>'email',''),coalesce(p_data->>'phone',''),'Annat',p_data->>'request','Zacke',p_data->'capacity') returning id into v;return v;
end $$;
revoke all on function public.capacity_submit_inquiry(jsonb) from public,anon,authenticated;
grant execute on function public.capacity_submit_inquiry(jsonb) to service_role;

create function public.capacity_status() returns jsonb language sql stable security definer set search_path=pg_catalog,public,private as $$
 select jsonb_build_object('enabled',c->'enabled','bookingOpen',c->'bookingOpen','heightLimit',c->'heightLimit') from (select private.capacity_config() c) q
$$;
revoke all on function public.capacity_status() from public;
grant execute on function public.capacity_status() to anon,authenticated,service_role;

-- Extend the existing access-controlled work order projection when ADM-02 is installed.
do $upgrade$ declare definition text; begin
 if to_regprocedure('public.work_order_get(text)') is not null then
 select pg_get_functiondef('public.work_order_get(text)'::regprocedure) into definition;
 definition:=replace(definition,$find$'booking_time',booking_time,'price',price$find$,$replacement$'booking_time',booking_time,'window_groups',window_groups,'capacity_estimate',capacity_estimate,'capacity_mode',capacity_mode,'capacity_second_date',capacity_second_date,'price',price$replacement$);
 execute definition;
 end if;
end $upgrade$;

create function private.capacity_invitation_guard() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if new.invitation_type='reserved_date' and new.status='active' and new.expires_at>now() then
 perform pg_advisory_xact_lock(506005);
 if exists(select 1 from public.bookings b where b.capacity_mode is not null and b.status in ('pending','confirmed','awaiting_confirmation') and (b.booking_date=new.booking_date or b.capacity_second_date=new.booking_date)) then raise exception 'booking_date_unavailable' using errcode='23505';end if;
 end if;return new;
end $$;
revoke all on function private.capacity_invitation_guard() from public,anon,authenticated;
create trigger adm05_capacity_invitation_guard before insert or update on public.booking_invitations for each row execute function private.capacity_invitation_guard();

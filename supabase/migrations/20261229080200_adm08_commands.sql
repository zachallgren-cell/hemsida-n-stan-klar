alter table public.staff_notifications drop constraint staff_notifications_kind_check;
alter table public.staff_notifications add constraint staff_notifications_kind_check check(kind in ('assigned','changed','reminder','escalated','clock_in','clock_out','clock_lead'));
create view adm08.due as
select a.id assignment_id,a.schedule_version,case when k<>'clock_lead' then a.staff_user_id else (select f.user_id from adm08.settings cfg join public.staff_profiles f on f.user_id=cfg.lead_id where f.status='active' and f.role='supervisor') end recipient,k kind
from public.staff_job_assignments a join public.staff_jobs j on j.id=a.job_id
cross join lateral private.staff_shift_range(j.scheduled_start,j.estimated_minutes,j.travel_minutes) r
cross join (values('clock_in'),('clock_out'),('clock_lead')) t(k)
where a.status<>'released' and j.status<>'cancelled' and
case when k='clock_in' then a.status<>'completed' and j.status<>'completed' and now()>=lower(r)+interval '10 minutes' and now()<upper(r)
 and not exists(select from adm08.shift s where s.person=a.staff_user_id and (s.assignment=a.id or tstzrange(s.started,s.ended)&&r))
else now()>=upper(r)+case when k='clock_out' then interval '30 minutes' else interval '60 minutes' end
 and exists(select from adm08.shift s where s.person=a.staff_user_id and s.ended is null and (s.started<upper(r) or s.assignment=a.id))
 and not exists(select from public.staff_job_assignments b join public.staff_jobs l on l.id=b.job_id where b.staff_user_id=a.staff_user_id and b.status in ('assigned','claimed') and l.status not in ('cancelled','completed') and l.scheduled_start+make_interval(mins=>l.estimated_minutes)>upper(r) and adm08.day(l.scheduled_start)=adm08.day(j.scheduled_start)) end;
create function adm08.notify() returns void language plpgsql security definer set search_path=pg_catalog,adm08 as $$
begin
 insert into public.staff_notifications(assignment_id,schedule_version,recipient,kind) select * from adm08.due on conflict do nothing;
 update public.staff_notifications n set read_at=now() where n.kind in ('clock_in','clock_out','clock_lead') and n.read_at is null and not exists(select from adm08.due d where (d.assignment_id,d.schedule_version,d.kind)=(n.assignment_id,n.schedule_version,n.kind));
 -- ADM-07 confirmation can mark all notifications as read. Clock reminders depend on clock state.
 update public.staff_notifications n set read_at=null,recipient=d.recipient from adm08.due d
 where (n.assignment_id,n.schedule_version,n.kind)=(d.assignment_id,d.schedule_version,d.kind)
 and (n.read_at is not null or n.recipient is distinct from d.recipient);
end $$;
do $$begin if exists(select from pg_extension where extname='pg_cron') then perform cron.schedule('adm08-reminders','* * * * *','select adm08.notify()');end if;end $$;

create function adm08.correct(p jsonb,u uuid) returns void language plpgsql as $$
declare a timestamptz:=(p->>'started')::timestamptz;b timestamptz:=(p->>'ended')::timestamptz;
 sid uuid:=(p->>'shift')::uuid;rid uuid:=nullif(p->>'rest','')::uuid;
begin
 if a is null or b is null then raise exception 'Ange start och slut.';end if;
 if p->>'kind'='pass' then
 if sid is null then insert into adm08.shift(person,category,started,ended) values(u,coalesce((p->>'category')::int,1),a,b);
 else update adm08.shift set started=a,ended=b,approved=false,category=coalesce((p->>'category')::int,category) where id=sid and person=u;
 if not found then raise exception 'Okänt pass';end if;end if;
 elsif p->>'kind'='rast' then
 update adm08.shift set approved=false where id=sid and person=u;
 if not found then raise exception 'Okänt pass';end if;
 if rid is null then insert into adm08.rest(shift_id,started,ended,paid) values(sid,a,b,coalesce((p->>'paid')::boolean,false));
 else update adm08.rest set started=a,ended=b,paid=coalesce((p->>'paid')::boolean,paid) where id=rid and shift_id=sid;
 if not found then raise exception 'Okänd rast';end if;end if;
 else raise exception 'Välj pass eller rast.';end if;
end $$;

create function adm08.team_action(op text,p jsonb,u uuid,admin_ok boolean) returns void language plpgsql as $$
declare j uuid:=(p->>'job')::uuid; t timestamptz:=clock_timestamp(); x uuid:=(p->>'member')::uuid; r adm08.run;crew_ids uuid[];
begin
 perform 1 from public.staff_jobs where id=j and status not in ('cancelled','completed') for update;
 if not found and not (admin_ok and op='stop') then raise exception 'Jobbet är inte aktivt.';end if;
 select array_agg(a.staff_user_id) into crew_ids from public.staff_job_assignments a join public.staff_profiles f on f.user_id=a.staff_user_id where a.job_id=j and a.status in ('assigned','claimed') and f.status='active';
 if not admin_ok and not exists(select from public.staff_profiles where user_id=u and role='supervisor' and u=any(crew_ids)) then raise exception 'Tilldelad arbetsledare krävs.';end if;
 select * into r from adm08.run where job=j;
 if op='start' and r.job is null and crew_ids is not null then
 insert into adm08.run values(j,'running',crew_ids) returning * into r;
 elsif op='continue' and r.state='paused' then
 update adm08.run set state='running',crew=array(select unnest(r.crew) intersect select unnest(crew_ids)) where job=j returning * into r;
 elsif op in ('pause','stop') and (r.state='running' or (r.state='paused' and op='stop')) then
 update adm08.span set ended=t where job=j and ended is null;
 update adm08.run set state=case when op='stop' then 'done' else 'paused' end where job=j;
 return;
 elsif op='join' and r.state='running' and x=any(crew_ids) and not x=any(r.crew) then
 update adm08.run set crew=array_append(crew,x) where job=j;
 insert into adm08.span(job,person,started) values(j,x,t);return;
 elsif op='leave' and r.state='running' and x=any(r.crew) then
 update adm08.run set crew=array_remove(crew,x) where job=j;
 update adm08.span set ended=t where job=j and person=x and ended is null;return;
 else raise exception 'Kontrollera bemanning och timerstatus. Uppdatera sidan.';end if;
 if cardinality(r.crew)=0 then raise exception 'Deltagare saknas';end if;
 insert into adm08.span(job,person,started) select j,unnest(array_append(r.crew,null)),t;
end $$;

create function adm08.payroll(m date) returns jsonb language sql as $$
 with rows as materialized (select r.*,f.display_name,f.hired_on from adm08.report r join public.staff_profiles f on f.user_id=r.person where not owner and day>=m and day<m+interval '1 month')
 select jsonb_build_object('month',m,'revision',coalesce((select max(seq) from adm08.audit where entity not in ('goal','observation')),0),'rows',(select jsonb_agg(to_jsonb(r)-'available'-'part' order by day,started) from rows r),
 'corrections',(select jsonb_agg(a order by seq) from adm08.audit a where entity in ('shift','rest','request') and action in ('correct','accept','reject','request','approve','remove','manual') and exists(select from rows r where r.id::text in (a.current_value->>'id',a.current_value->>'shift_id',a.prior->>'shift_id',a.current_value#>>'{proposal,shift}') or (a.entity='request' and a.current_value->>'person'=r.person::text and left(a.current_value#>>'{proposal,started}',7)=to_char(m,'YYYY-MM')))),
 'allocation',(select jsonb_agg(a) from adm08.allocation a where not owner and day>=m and day<m+interval '1 month'),
 'blocked',exists(select from rows where ended is null or issue is not null or cost is null or number is null or hired_on is null or hired_on>day)
 or exists(select from adm08.request where decision is null and adm08.day((proposal->>'started')::timestamptz)>=m and adm08.day((proposal->>'started')::timestamptz)<m+interval '1 month')
 or exists(select from adm08.errors where adm08.day(started)<m+interval '1 month' and adm08.day(ended-interval '1 microsecond')>=m)
 or exists(select from adm08.run r join adm08.span s on r.job=s.job where r.state='paused' and adm08.day(s.started)<m+interval '1 month' and adm08.day(s.ended)>=m)
 or exists(select from adm08.span where ended is null and adm08.day(started)<m+interval '1 month')
 or not exists(select from rows))
$$;

create function adm08.command(op text,p jsonb,u uuid,admin_ok boolean) returns void language plpgsql as $$
declare s adm08.shift; req adm08.request; t timestamptz:=clock_timestamp();why text:=nullif(trim(p->>'reason'),'');
 who uuid:=coalesce((p->>'person')::uuid,u);m date:=(p->>'month')::date; snap jsonb; cat int:=(p->>'category')::int; v int;
begin
 perform set_config('adm08.reason',coalesce(why,op),true);perform set_config('adm08.action',op,true);
 if op in ('correct','accept','reject','request','approve','span','reopen','manual','remove') and why is null then raise exception 'Ange motivering.';end if;
 select * into s from adm08.shift where person=u and ended is null;
 if op in ('out','break','resume') and p ? 'expected' and s.id is distinct from (p->>'expected')::uuid then raise exception 'Passet har ändrats. Uppdatera innan du fortsätter.';end if;
 if op in ('in','break','resume','out','manual','request') and not private.is_active_staff() then raise exception 'Aktiv personalprofil krävs.';end if;
 if op='in' and s.id is not null then raise exception 'Redan instämplad.';end if;
 if op='in' and s.id is null then
 insert into adm08.shift(person,category,started) values(u,coalesce(cat,1),t);
 elsif op='break' and s.id is not null then
 insert into adm08.rest(shift_id,started,paid) select s.id,t,case when p->>'lunch'='true' then false else paid end from adm08.settings;
 elsif op='resume' then
 update adm08.rest set ended=t where shift_id=s.id and ended is null;
 if not found then raise exception 'Ingen pågående rast.';end if;
 elsif op='out' and s.id is not null then
 update adm08.shift set ended=t where id=s.id;
 elsif op in ('start','pause','continue','stop','join','leave') then perform adm08.team_action(op,p,u,admin_ok);
 elsif op='request' then
 if p->>'kind' not in ('pass','rast') or (p->>'kind'='rast' and p->>'shift' is null) then raise exception 'Välj ett arbetspass.';end if;
 if (p->>'started')::timestamptz is null or (p->>'ended')::timestamptz is null or (p->>'started')::timestamptz>=(p->>'ended')::timestamptz or (p->>'ended')::timestamptz>t or
 (p->>'shift' is not null and not exists(select from adm08.shift where id=(p->>'shift')::uuid and person=u)) then raise exception 'Kontrollera pass och tider.';end if;
 if p->>'kind'='rast' and p->>'rest' is not null and not exists(select from adm08.rest where id=(p->>'rest')::uuid and shift_id=(p->>'shift')::uuid) then raise exception 'Kontrollera rast.';end if;
 insert into adm08.request(person,proposal,reason) values(u,jsonb_strip_nulls(jsonb_build_object(
 'shift',p->>'shift','kind',p->>'kind','category',cat,'started',(p->>'started')::timestamptz,'ended',(p->>'ended')::timestamptz,'rest',p->>'rest')),why);
 elsif op='manual' and exists(select from adm08.employee where person=u and owner) then perform adm08.correct(jsonb_build_object('kind','pass','category',cat,'started',p->>'started','ended',p->>'ended'),u);
 elsif not admin_ok then raise exception 'Åtgärden är inte tillåten. Uppdatera status.';
 elsif op='correct' then perform adm08.correct(p,who);
 elsif op in ('accept','reject') then
 select * into strict req from adm08.request where id=(p->>'id')::uuid and decision is null;
 if op='accept' then
 perform set_config('adm08.reason',req.reason||' – '||why,true);
 perform adm08.correct(req.proposal,req.person);
 end if;
 update adm08.request set reply=why,decision=case when op='accept' then 'Godkänd' else 'Avslagen' end where id=req.id;
 elsif op='approve' then
 update adm08.shift set approved=true where id=(p->>'shift')::uuid and ended is not null;
 if not found then raise exception 'Avsluta passet först.';end if;
 elsif op='span' then
 if p->>'ended' is null then raise exception 'Ange slut.';end if;
 if p->>'id' is null then insert into adm08.span(job,person,started,ended) values((p->>'job')::uuid,nullif(p->>'member','')::uuid,(p->>'started')::timestamptz,(p->>'ended')::timestamptz);
 else update adm08.span set started=(p->>'started')::timestamptz,ended=(p->>'ended')::timestamptz,person=nullif(p->>'member','')::uuid where id=(p->>'id')::uuid and ended is not null;
 if not found then raise exception 'Stoppa timern först.';end if;end if;
 elsif op='remove' then
 if p->>'rest' is not null then perform adm08.unlocked(started,ended) from adm08.rest where id=(p->>'rest')::uuid; update adm08.shift set approved=false where id=(select shift_id from adm08.rest where id=(p->>'rest')::uuid);delete from adm08.rest where id=(p->>'rest')::uuid and ended is not null;
 else perform adm08.unlocked(started,ended) from adm08.span where id=(p->>'id')::uuid;delete from adm08.span where id=(p->>'id')::uuid and ended is not null;end if;
 elsif op='settings' then update adm08.settings set lead_id=nullif(p->>'lead_id','')::uuid,early=(p->>'early')::int,late=(p->>'late')::int,paid=(p->>'paid')::boolean;
 elsif op='category' then
 if cat is null then insert into adm08.category(label,operational) values(p->>'label',(p->>'operational')::boolean);
 else update adm08.category set label=p->>'label' where id=cat;end if;
 elsif op='profile' then
 insert into public.staff_profiles(user_id,display_name,email,role)
 select u,trim(p->>'name'),email,'supervisor' from auth.users where id=u;
 insert into adm08.employee(person,owner) values(u,true);
 elsif op='employee' then
 if exists(select from adm08.shift sh left join adm08.employee em on em.person=sh.person where sh.person=who and coalesce(em.owner,false)<>(p->>'owner')::boolean and exists(select from adm08.period y where y.reopened is null and tstzrange(sh.started,sh.ended)&&tstzrange(y.month::timestamptz,(y.month+interval '1 month')::timestamptz))) then raise exception 'Kan inte byta löneform för låsta tider.';end if;
 if exists(select from adm08.period z cross join lateral jsonb_array_elements(z.snapshot->'rows') x where z.reopened is null and x->>'person'=who::text and (p->>'owner')::boolean) then raise exception 'Personen finns i låst löneperiod.';end if;
 update public.staff_profiles set hired_on=nullif(p->>'hired','')::date where user_id=who;
 insert into adm08.employee values(who,nullif(trim(p->>'number'),''),nullif(trim(p->>'fortnox'),''),(p->>'owner')::boolean,p->>'team')
 on conflict(person) do update set number=excluded.number,fortnox=excluded.fortnox,owner=excluded.owner,team=excluded.team;
 elsif op='rate' then
 perform adm08.unlocked((p->>'valid')::date::timestamptz,(select min(valid)::timestamptz from adm08.rate where person=who and category=cat and valid>(p->>'valid')::date));
 if not exists(select from adm08.employee where person=who and ((owner and cat>0) or (not owner and cat=0))) then raise exception 'Spara personaluppgifterna först.';end if;
 insert into adm08.rate values(who,cat,(p->>'valid')::date,(p->>'wage')::numeric,nullif(p->>'holiday','')::numeric,nullif(p->>'fee','')::numeric,nullif(p->>'extra','')::numeric)
 on conflict(person,category,valid) do update set wage=excluded.wage,holiday=excluded.holiday,fee=excluded.fee,extra=excluded.extra;
 elsif op in ('lock','reopen') and extract(day from m)=1 then
 if op='reopen' then
 update adm08.period set reopened=t where month=m and reopened is null and (not p ? 'expected' or version=(p->>'expected')::int);
 if not found then raise exception 'Periodens version har ändrats.';end if;
 else
 if m+interval '1 month'>adm08.day(t) then raise exception 'Månaden har inte avslutats.';end if;
 snap:=adm08.payroll(m);
 if p ? 'revision' and (p->>'revision')::bigint<>(snap->>'revision')::bigint then raise exception 'Underlaget har ändrats. Granska månaden igen.';end if;
 if (snap->>'blocked')::boolean then raise exception 'Kontrollera tider, rättelser, deltagare, anställningsnummer, anställningsdatum och lönevärden.';end if;
 select coalesce(max(version),0)+1 into v from adm08.period where month=m;
 insert into adm08.period(month,version,approved_by,snapshot) values(m,v,u,snap);
 end if;
 else raise exception 'Ogiltig åtgärd eller inaktuell status.';end if;
end $$;

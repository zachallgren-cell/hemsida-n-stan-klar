create view adm08.jobs as
select j.id,j.booking_id,j.scheduled_start,j.customer_name,j.status,j.estimated_minutes,j.required_staff,j.travel_minutes,o.packing_minutes,
 concat_ws(' · ',j.service_label,nullif(nullif(j.service_scope,''),j.service_label),nullif(o.method,'')) service,
 (regexp_match(j.window_count,'^([0-9]+)(?: fönster totalt)?$'))[1]::numeric windows,
 nullif(j.commission_base_ex_vat_ore,0)/100.0 revenue,
 (select coalesce(sum(amount_ex_vat_ore),0)/100.0 from public.staff_job_costs where job_id=j.id and category<>'payroll_oncost') direct,
 (j.estimated_minutes+j.travel_minutes+o.packing_minutes)*j.required_staff*60 planned_total,
 adm08.seconds(c.spans) clock_seconds,r.state,r.crew
from public.staff_jobs j left join public.booking_work_orders o on o.booking_id=j.booking_id
left join adm08.run r on r.job=j.id left join adm08.clocks c on c.job=j.id and c.person is null;

-- ADM-11 / EKO-08: do not compare a clock estimate with measured person-time.
create view adm08.job_actuals as
with totals as (select job,sum(clean) measured,sum(overhead) allocated,sum(clean+overhead) actual,
 bool_or(preliminary) incomplete from adm08.allocation group by job)
select j.id,j.booking_id,j.service,j.planned_total,j.clock_seconds,t.measured,t.allocated,t.actual,
 t.incomplete or coalesce(j.state in ('running','paused'),false) or exists(select from adm08.errors e where e.job=j.id) preliminary,
 case when j.planned_total>0 then t.actual-j.planned_total>=1800 and t.actual>=1.25*j.planned_total end eko08
from adm08.jobs j join totals t on j.id=t.job;
create table adm08.metric(code text primary key,label text,formula text,unit text,private boolean);
insert into adm08.metric values
('productive','Produktiv putstid','Putsade personsekunder / betald operativ tid × 100','%',false),
('hours','Arbetstid','Betald tid i timmar. Vid tjänstefilter används fördelad tid.','h',false),
('clean','Putstid','Uppmätt putstid efter personliga raster','h',false),
('cost','Personalkostnad','Bruttolön inklusive semesterersättning, avgifter och övrigt','kr',true),
('revenue','Intäkt per persontimme','Intäkt exklusive moms / tilldelade persontimmar för fullständiga jobb','kr/h',true),
('windows','Fönster per putspersontimme','Hela arbetslagets fönster / uppmätta putspersontimmar vid känd mängd','st/h',false),
('within','Jobb inom planerad tid','Andel fullständiga jobb inom planerad total persontid med känd plan','%',false),
('manual','Manuell uppföljning','Senast registrerade mätvärde under perioden','',false);
create table adm08.goal(
 id uuid primary key default gen_random_uuid(),name text not null check(trim(name)<>''),description text,category text not null,
 responsible uuid references public.staff_profiles(user_id),metric text not null references adm08.metric,
 target numeric not null,unit text not null,op text not null check(op in ('>=','<=')),starts date not null,ends date not null check(ends>=starts),
 person uuid references public.staff_profiles(user_id),team text,service text,visible boolean not null default false,
 state text not null check(state in ('Aktivt','Utkast','Pausat','Avslutat')),check(person is null or team is null));
create unique index goal_name on adm08.goal(lower(trim(name)),starts);
create table adm08.observation(id uuid primary key default gen_random_uuid(),goal uuid references adm08.goal not null,day date not null,value numeric,note text,followup text,actor uuid,created timestamptz default now());
alter table adm08.metric enable row level security;
alter table adm08.goal enable row level security;
alter table adm08.observation enable row level security;
create trigger log_change after insert or update on adm08.goal for each row execute function adm08.record_change();
create trigger log_change after insert on adm08.observation for each row execute function adm08.record_change();
insert into adm08.goal(name,description,category,metric,target,unit,op,starts,ends,state) values
('Återbokningsgrad bland 2026 års kunder','Andel unika kunder från 2026 som återbokar. Kontrollera kundurval och period.','Försäljning','manual',60,'%','>=','2027-01-01','2027-12-31','Utkast'),
('Abonnemang bland återkommande kunder','Andel återkommande kunder som tecknar abonnemang. Kontrollera mätperiod.','Försäljning','manual',25,'%','>=','2027-01-01','2027-12-31','Utkast') on conflict do nothing;

create function adm08.goal_command(opcode text,p jsonb) returns void language plpgsql as $$
declare g adm08.goal;begin
 perform set_config('adm08.action',opcode,true);
 if opcode='observe' then
 select * into strict g from adm08.goal where id=(p->>'goal')::uuid;
 if nullif(p->>'value','') is not null and (g.metric<>'manual' or (p->>'day')::date not between g.starts and least(current_date,g.ends)) then raise exception 'Välj ett datum inom mätperioden för ett manuellt mål.';end if;
 insert into adm08.observation(goal,day,value,note,followup,actor) values(g.id,(p->>'day')::date,nullif(p->>'value','')::numeric,p->>'note',p->>'followup',auth.uid());return;
 end if;
 select * into g from jsonb_populate_record(null::adm08.goal,p);
 g.id:=coalesce(g.id,gen_random_uuid());g.team:=nullif(trim(g.team),'');g.service:=nullif(g.service,'');
 if g.metric in ('windows','revenue','within') and g.person is not null then raise exception 'Välj ett arbetslag eller hela företaget för jobbresultat.';end if;
 if g.visible and (g.category='Ekonomi' or (select private from adm08.metric where code=g.metric)) then raise exception 'Ekonomiska mål är privata.';end if;
 insert into adm08.goal select g.* on conflict(id) do update set
 (name,description,category,responsible,metric,target,unit,op,starts,ends,person,team,service,visible,state)=
 (g.name,g.description,g.category,g.responsible,g.metric,g.target,g.unit,g.op,g.starts,g.ends,g.person,g.team,g.service,g.visible,g.state);
end $$;

create function adm08.progress(g adm08.goal) returns jsonb language plpgsql stable as $$
begin
 if g.metric='manual' then return (select jsonb_agg(jsonb_build_object('day',day,'value',value) order by day,created) from adm08.observation where goal=g.id and value is not null and day between g.starts and least(current_date,g.ends));end if;
 -- Count each job once, on the day of its last measured interval. Exclude mixed teams in a team comparison.
 if g.metric in ('windows','revenue','within') then
 return (with completed as (
 select j.id,j.revenue,j.windows,x.actual,x.measured,x.planned_total,
 (select max(day) from adm08.allocation a where a.job=j.id) as day
 from adm08.job_actuals x join adm08.jobs j on j.id=x.id
 where not x.preliminary and (g.service is null or j.service=g.service)
 and (g.team is null or not exists(select from adm08.allocation a left join adm08.employee e on e.person=a.person where a.job=j.id and e.team is distinct from g.team))
 and case g.metric when 'windows' then j.windows is not null when 'revenue' then j.revenue is not null else x.planned_total>0 end
 ), points as (
 select day,sum(count(*)) over w n,
 case g.metric when 'windows' then 3600*sum(sum(windows)) over w/nullif(sum(sum(measured)) over w,0)
 when 'revenue' then 3600*sum(sum(revenue)) over w/nullif(sum(sum(actual)) over w,0)
 else 100.0*sum(count(*) filter(where actual<=planned_total)) over w/nullif(sum(count(*)) over w,0) end as value
 from completed where day between g.starts and least(current_date,g.ends) group by day window w as (order by day))
 select jsonb_agg(to_jsonb(points) order by day) from points);
 end if;
 return (with data as (
 select r.day,r.id,r.operational,r.owner,
 case when g.service is null then r.paid_seconds else a.clean+a.overhead end paid,
 case when g.service is null then r.clean else a.clean end clean,
 case when g.service is null then r.cost else r.cost*(a.clean+a.overhead)/nullif(r.paid_seconds,0) end cost
 from adm08.report r left join adm08.allocation a on g.service is not null and (a.day,a.id)=(r.day,r.id)
 left join adm08.jobs j on j.id=a.job
 where r.day between g.starts and least(current_date,g.ends) and r.ended is not null and (g.person is null or g.person=r.person)
 and (g.team is null or g.team=r.team) and (g.service is null or g.service=j.service)
 ),points as (select day,sum(sum(paid)) over w total,sum(sum(paid) filter(where operational)) over w oper,
 sum(sum(clean)) over w washed,sum(sum(cost)) over w costs,sum(count(*) filter(where not owner and cost is null)) over w missing,
 sum(count(*)) over w n from data group by day window w as (order by day))
 select jsonb_agg(jsonb_build_object('day',day,'n',n,'value',case g.metric when 'productive' then washed*100/nullif(oper,0) when 'clean' then washed/3600 when 'hours' then total/3600 when 'cost' then case when missing=0 then costs end end) order by day) from points);
end $$;

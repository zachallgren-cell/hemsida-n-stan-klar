create function public.adm08(op text,p jsonb default '{}') returns jsonb
language plpgsql security definer set search_path=pg_catalog,adm08 set timezone='Europe/Stockholm' as $$
declare u uuid:=auth.uid(); ok boolean:=coalesce(private.is_booking_admin_aal2(),false);
 j uuid:=(p->>'job')::uuid; m date:=(p->>'month')::date; z jsonb;lead_ok boolean;
begin
 if p->>'portal'='personal' then ok:=false;end if;
 if u is null or not(ok or private.is_active_staff()) then raise exception 'Behörighet saknas.';end if;
 if op='watch' then
 select exists(select from public.staff_job_assignments a join public.staff_profiles f on f.user_id=a.staff_user_id where a.staff_user_id=u and a.job_id=j and a.status in ('assigned','claimed') and f.role='supervisor') into lead_ok;
 if not (ok or lead_ok) then return null;end if;
 return (select jsonb_build_object('id',j,'state',state,'crew',crew,'plan',estimated_minutes,'clock',clock_seconds,'now',statement_timestamp(),
 'people',(select jsonb_agg(jsonb_build_object('id',user_id,'name',display_name)) from public.staff_profiles f where user_id=any(crew) or exists(select from public.staff_job_assignments a where a.staff_user_id=f.user_id and a.job_id=j and a.status in ('assigned','claimed'))),
 'clean',(select sum(clean) from adm08.allocation where job=j),'paid',(select sum(clean+overhead) from adm08.allocation where job=j))
 from adm08.jobs where id=j);
 elsif op='goals' then
 return jsonb_build_object('list',(select jsonb_agg(case when ok then to_jsonb(g)||jsonb_build_object('observations',(select jsonb_agg(o order by created desc) from adm08.observation o where goal=g.id),'history',(select jsonb_agg(a order by seq desc) from adm08.audit a where entity='goal' and current_value->>'id'=g.id::text))
 else jsonb_build_object('name',g.name,'target',g.target,'unit',g.unit,'op',g.op,'ends',g.ends,'state',g.state) end ||
 jsonb_build_object('series',adm08.progress(g),'formula',k.formula) order by g.ends)
 from adm08.goal g join adm08.metric k on k.code=g.metric where ok or (g.visible and not k.private and g.category<>'Ekonomi' and g.state in ('Aktivt','Avslutat') and (g.person is null or g.person=u) and (g.team is null or g.team=(select team from adm08.employee where person=u)))),
 'metrics',case when ok then (select jsonb_agg(k) from adm08.metric k) end);
 elsif op='payroll' and ok then
 select snapshot||jsonb_build_object('version',version,'approved',created,'by',approved_by) into z from adm08.period where month=m and (case when p->>'version' is null then reopened is null else version=(p->>'version')::int end);
 return coalesce(z,adm08.payroll(m));
 elsif op='read' then
 perform adm08.notify();
 select jsonb_build_object('now',statement_timestamp(),'me',u,'owner',coalesce((select owner from adm08.employee where person=u),false),
 'settings',(select case when ok then to_jsonb(c) else to_jsonb(c)-'lead_id' end from adm08.settings c),'categories',(select jsonb_agg(c order by id) from adm08.category c),
 'notices',(select jsonb_agg(jsonb_build_object('kind',n.kind,'name',f.display_name,'time',j2.scheduled_start)) from public.staff_notifications n join public.staff_job_assignments a on a.id=n.assignment_id join public.staff_jobs j2 on j2.id=a.job_id join public.staff_profiles f on f.user_id=a.staff_user_id where n.read_at is null and n.kind in ('clock_in','clock_out','clock_lead') and (n.recipient=u or (ok and n.kind='clock_lead'))),
 'requests',(select jsonb_agg(q order by created desc) from adm08.request q where ok or person=u),
 'rows',(select jsonb_agg((to_jsonb(r)-'part'-'available') || jsonb_build_object('locked',exists(select from adm08.period where reopened is null and month=date_trunc('month',r.day)::date)) order by day desc,started desc) from adm08.report r where ok or person=u)) into z;
 if not ok then
 -- Employer settings and calculation costs never leave the administrative boundary.
 return z||jsonb_build_object('rows',(select jsonb_agg(x-array['holiday','fee','extra','employer_fee','other_cost','cost','owner_cost','fortnox','number','team']::text[] - case when (x->>'owner')::boolean then 'wage' else 'hidden' end) from jsonb_array_elements(nullif(z->'rows','null')) x));
 end if;
 return z||jsonb_build_object(
 'people',(select jsonb_agg(coalesce(to_jsonb(e),'{}')||jsonb_build_object('person',f.user_id,'name',f.display_name,'role',f.role,'active',f.status='active','hired',f.hired_on) order by f.display_name) from public.staff_profiles f left join adm08.employee e on e.person=f.user_id),
 'jobs',(select jsonb_agg(to_jsonb(b)||jsonb_build_object('eko08',x.eko08,'preliminary',x.preliminary) order by b.scheduled_start desc) from adm08.jobs b left join adm08.job_actuals x on x.id=b.id),
 'roster',(select jsonb_agg(b) from adm08.roster b),
 'assignments',(select jsonb_agg(jsonb_build_object('id',id,'person',staff_user_id,'job',job_id)) from public.staff_job_assignments where status<>'released'),
 'spans',(select jsonb_agg(b order by started desc) from adm08.span b),
 'errors',(select jsonb_agg(b) from adm08.errors b),
 'allocation',(select jsonb_agg(b) from adm08.allocation b),
 'periods',(select jsonb_agg(jsonb_build_object('month',month,'version',version,'reopened',reopened,'created',created)) from adm08.period),
 'rates',(select jsonb_agg(b order by valid desc) from adm08.rate b),
 'audit',(select jsonb_agg(a order by seq desc) from adm08.audit a where entity not in ('period','goal','observation')));
 end if;
 -- Small company ledger: serialize mutations including period closure. No client time for timers.
 perform pg_advisory_xact_lock(82008200);
 insert into adm08.receipt values(u,(p->>'key')::uuid) on conflict do nothing;
 if not found then return 'true'::jsonb;end if;
 if op in ('goal','observe') and ok then perform adm08.goal_command(op,p);
 else perform adm08.command(op,p,u,ok);end if;
 return 'true'::jsonb;
exception
 when check_violation then raise exception 'Kontrollera datum, belopp, arbetslag och obligatoriska fält.';
 when not_null_violation or foreign_key_violation then raise exception 'Obligatoriska uppgifter saknas eller har ändrats.';
 when no_data_found then raise exception 'Posten saknas eller är redan behandlad.';
 when unique_violation then raise exception 'Redan registrerat. Uppdatera och kontrollera uppgifterna.';
end $$;
revoke all on function public.adm08(text,jsonb) from public,anon;
grant execute on function public.adm08(text,jsonb) to authenticated;
revoke all on all functions in schema adm08 from public,anon,authenticated;

-- Keep ADM-02 checklist and legacy timers, also accept measured participation.
create or replace function public.staff_stop_job_time(p_job_id uuid, p_action text default 'pause')
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  missing_required integer;
  stopped_count integer;
begin
  if not private.is_active_staff() then raise exception 'Active staff account required'; end if;
  if p_action not in ('pause', 'completed') then raise exception 'Invalid action'; end if;
  if not exists (
    select 1 from public.staff_job_assignments
    where job_id = p_job_id and staff_user_id = auth.uid() and status in ('claimed', 'assigned')
  ) then raise exception 'Du är inte tilldelad det här jobbet'; end if;
  if p_action='completed' and exists(select from adm08.run where job=p_job_id and state<>'done') then raise exception 'Avsluta putsningen först.';end if;
  if p_action = 'completed' then
    select count(*) into missing_required from public.staff_job_checklist_items
    where job_id = p_job_id and required and not completed;
    if missing_required > 0 then raise exception 'Slutför alla obligatoriska checklistpunkter först'; end if;
  end if;

  update public.staff_time_entries
  set ended_at = clock_timestamp(), stop_reason = p_action
  where job_id = p_job_id and staff_user_id = auth.uid() and ended_at is null;
  get diagnostics stopped_count = row_count;
  if p_action = 'pause' and stopped_count = 0 then raise exception 'Ingen aktiv timer hittades för jobbet'; end if;
  if p_action = 'completed' and stopped_count = 0 and not exists (
    select 1 from public.staff_time_entries where job_id = p_job_id and staff_user_id = auth.uid()
  ) and not exists(select from adm08.span where job=p_job_id and person=auth.uid() and ended is not null) then raise exception 'Starta arbetstiden innan jobbet slutförs'; end if;

  if p_action = 'completed' then
    update public.staff_job_assignments set status = 'completed', completed_at = now()
    where job_id = p_job_id and staff_user_id = auth.uid() and status in ('claimed', 'assigned');
  end if;
  perform private.recalculate_staff_job_commissions(p_job_id);
  insert into public.staff_job_events (job_id, actor_user_id, event_type, summary)
  values (p_job_id, auth.uid(), case when p_action = 'completed' then 'job_completed_by_staff' else 'timer_paused' end,
    case when p_action = 'completed' then 'Medarbetaren slutförde sin del av jobbet.' else 'Arbetstiden pausades.' end);
end;
$$;

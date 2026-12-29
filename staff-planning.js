(function () {
  'use strict';
  const zone = 'Europe/Stockholm';
  const escape = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
  const localDay = value => new Intl.DateTimeFormat('sv-SE', {timeZone: zone, year:'numeric', month:'2-digit', day:'2-digit'}).format(new Date(value));
  const localTime = value => new Intl.DateTimeFormat('sv-SE', {timeZone: zone, hour:'2-digit', minute:'2-digit'}).format(new Date(value));
  const addDay = (day, n) => new Date(new Date(day + 'T12:00:00Z').getTime() + n * 86400000).toISOString().slice(0,10);
  const shiftStart = job => new Date(new Date(job.scheduled_start).getTime() - Number(job.travel_minutes || 0) * 60000);
  const label = assignment => assignment.status === 'completed' ? 'Slutfört' : assignment.confirmed_at ? 'Bekräftat' : 'Tilldelat – väntar på bekräftelse';
  function mount({element, client, planner = false, availabilityOnly = false, onChange = () => {}, onData = () => {}}) {
    let data = null, selectedStaff = '', week = 0, generation = 0, busy = false, active = true;
    const rpc = async (name, args = {}) => { const result = await client.rpc(name, args); if (result.error) throw result.error; return result.data; };
    element.innerHTML = `<section class="planning-shell ${planner ? 'planning-admin' : ''}"><div class="planning-heading"><div><h2>${planner ? 'Tillgänglighet och planering' : availabilityOnly ? 'Min tillgänglighet' : 'Min tillgänglighet och mitt schema'}</h2><p>Kommande åtta veckor · svensk lokal tid (Europe/Stockholm).</p><p>${planner ? 'Planera varje vecka. Bemanningen ska vara bekräftad minst två veckor före passet.' : 'Markera när du inte kan jobba. Vid sjukdom eller annat viktigt förhinder: kontakta Martin direkt.'}</p></div><button type="button" data-plan-refresh>Uppdatera schema</button></div><p role="status" aria-live="polite" data-plan-message></p><div data-plan-content></div></section>`;
    const cleanups = [];
    const listen = (type, handler) => {element.addEventListener(type, handler);cleanups.push(() => element.removeEventListener(type,handler));};
    const message = element.querySelector('[data-plan-message]'), content = element.querySelector('[data-plan-content]');
    const name = id => data.staff.find(s => s.user_id === id)?.display_name || 'Personal';
    function assignments(job) { return data.assignments.filter(a => a.job_id === job.id); }
    function jobMarkup(job) {
      const people = assignments(job);
      const start = shiftStart(job);
      const end = new Date(new Date(job.scheduled_start).getTime() + Number(job.estimated_minutes || 0) * 60000);
      const ended = ['completed','cancelled'].includes(job.status);
      const confirmed = people.filter(a => a.confirmed_at).length;
      // Use Swedish calendar dates for the two-week planning target.
      const urgent = !ended && localDay(job.scheduled_start) <= addDay(data.today,14) && confirmed < job.required_staff;
      const conflict = people.some(a => a.conflict);
      const eligible = data.staff.filter(s => !people.some(a => a.staff_user_id === s.user_id) && !data.blocks.some(b => b.staff_user_id === s.user_id && new Date(b.starts_at) < end && new Date(b.ends_at) > start) && !data.assignments.some(a => {
        if (a.staff_user_id !== s.user_id || a.job_id === job.id) return false;
        const other = data.jobs.find(j => j.id === a.job_id);
        return other && other.status !== 'cancelled' && shiftStart(other) < end && new Date(other.scheduled_start).getTime() + Number(other.estimated_minutes) * 60000 > start.getTime();
      }));
      return `<article class="planning-job ${urgent || conflict ? 'planning-alert' : ''}" data-plan-job="${escape(job.id)}"><div class="planning-job-heading"><strong class="planning-job-clock">${escape(localTime(start))}–${job.estimated_minutes ? escape(localTime(end)) : '?'}</strong> <span>${escape(job.service_label)}</span></div>${job.travel_minutes != null ? `<span class="planning-job-timing"><span>På plats ${job.estimated_minutes ?? '–'} min från ${escape(localTime(job.scheduled_start))}</span> <span>Resa ${job.travel_minutes} min</span></span>` : ''}${end && localDay(end) !== localDay(start) ? `<span>Slutar ${escape(localDay(end))}</span>` : ''}${ended ? `<span>${job.status === 'completed' ? 'Slutfört' : 'Avbrutet'}</span>` : ''}${planner && urgent ? '<p class="planning-warning">Saknar bekräftad bemanning inom två veckor</p>' : ''}${people.map(a => `<div class="planning-person"><span class="planning-person-status" data-confirmed="${Boolean(a.confirmed_at)}">${planner ? escape(name(a.staff_user_id)) + ': ' : ''}${escape(label(a))}</span>${a.conflict ? '<strong class="planning-warning">Konflikt med blockering – tilldelningen ligger kvar. Kontakta Martin.</strong>' : ''}${planner && !a.confirmed_at && new Date(a.confirmation_requested_at).getTime() <= Date.now()-48*3600000 ? '<strong class="planning-warning">48 timmar utan kvittens – följ upp</strong>' : ''}${!planner && !a.confirmed_at && !ended ? `<button type="button" data-plan-confirm="${escape(a.id)}" data-version="${a.schedule_version}">Bekräfta pass</button>` : ''}${planner && !ended ? `<button type="button" data-plan-release="${escape(a.staff_user_id)}">Ta bort tilldelning</button>` : ''}</div>`).join('') || '<span>Ingen tilldelad</span>'}${planner && !ended ? `${job.estimated_minutes && eligible.length && people.length < job.required_staff ? `<form data-plan-assign><label>Tilldela personal<select name="staff" required><option value="">Välj personal</option>${eligible.map(s => `<option value="${escape(s.user_id)}">${escape(s.display_name)}</option>`).join('')}</select></label><button>Tilldela pass</button></form>` : ''}<details><summary>Ändra passets tid</summary><form data-plan-time><label>Datum<input name="day" type="date" value="${escape(localDay(job.scheduled_start))}" required></label><label>Ankomst<input name="start" type="time" value="${escape(localTime(job.scheduled_start))}" required></label><label>Tid på plats (min)<input name="minutes" type="number" min="1" max="1440" value="${job.estimated_minutes || ''}" required></label><label>Restid (min)<input name="travel" type="number" min="0" max="1440" value="${job.travel_minutes ?? ''}"></label><button>Spara ny tid</button><p>Den nya tiden aviseras och behöver bekräftas igen.</p></form></details>` : ''}</article>`;
    }
    function render() {
      if (!data || !active) return;
      const start = addDay(data.today, week*7), end = addDay(start,7);
      const visibleStaff = selectedStaff ? data.staff.filter(s => s.user_id === selectedStaff) : data.staff;
      const notices = availabilityOnly ? '' : data.notifications.map(n => {
        const job = data.jobs.find(j => j.id === n.job_id) || (n.scheduled_start ? {scheduled_start:n.scheduled_start} : null);
        return `<div class="task-item">${escape({assigned:'Du har tilldelats ett pass',changed:'Passet har en ny tid – bekräfta igen',reminder:'Påminnelse: bekräfta passet',escalated:'48 timmar utan kvittens – följ upp bemanningen'}[n.kind])}${job ? ` · ${escape(localDay(job.scheduled_start))} ${escape(localTime(job.scheduled_start))}` : ''}</div>`;
      }).join('');
      content.innerHTML = `<div class="planning-notices" aria-label="Aviseringar">${notices}</div><div class="planning-controls"><button type="button" data-plan-week="-1" ${week===0?'disabled':''}>Föregående vecka</button><strong>Vecka ${week+1} av 8 · ${start}–${addDay(end,-1)}</strong><button type="button" data-plan-week="1" ${week===7?'disabled':''}>Nästa vecka</button>${planner ? `<label>Visa personal<select data-plan-staff><option value="">Alla</option>${data.staff.map(s => `<option value="${escape(s.user_id)}" ${selectedStaff===s.user_id?'selected':''}>${escape(s.display_name)}</option>`).join('')}</select></label>` : ''}</div><div class="planning-days">${Array.from({length:7},(_,i) => {
        const day = addDay(start,i);
        const dayJobs = availabilityOnly ? [] : data.jobs.filter(j => {
          const last = new Date(new Date(j.scheduled_start).getTime()+Math.max(1,Number(j.estimated_minutes || 1440))*60000-1);
          return localDay(shiftStart(j))<=day && localDay(last)>=day && (!selectedStaff || assignments(j).some(a => a.staff_user_id===selectedStaff) || !assignments(j).length);
        });
        return `<section class="planning-day" data-plan-day="${day}"><h3>${escape(new Date(day+'T12:00:00Z').toLocaleDateString('sv-SE',{timeZone:zone,weekday:'long',day:'numeric',month:'long'}))}</h3><div class="planning-availability">${visibleStaff.map(s => {
          const blocks = data.blocks.filter(b => b.staff_user_id===s.user_id && localDay(b.starts_at)<=day && localDay(new Date(new Date(b.ends_at).getTime()-1))>=day);
          return `<div>${availabilityOnly ? '' : `<strong>${escape(s.display_name)}</strong>`}${blocks.length ? blocks.map(b => `<span class="planning-block">Kan inte jobba: ${b.all_day ? 'Hela dagen' : `${escape(localTime(b.starts_at))}–${escape(localTime(b.ends_at))}`}${!planner ? `<button type="button" data-plan-delete="${escape(b.id)}" aria-label="Ta bort blockering ${day}">Ta bort</button>` : ''}</span>`).join('') : '<span>Inga hinder registrerade</span>'}</div>`;
        }).join('')}</div>${!planner ? `<details><summary>Registrera förhinder</summary><form data-plan-block><label><input name="allDay" type="checkbox" checked> Jag kan inte jobba hela dagen</label><div data-plan-interval hidden><label>Från<input name="start" type="time" value="09:00" disabled></label><label>Till<input name="end" type="time" value="12:00" disabled></label></div><button>Spara blockering</button></form></details>` : ''}${dayJobs.map(jobMarkup).join('')}</section>`;
      }).join('')}</div>`;
    }
    async function refresh() {
      const current = ++generation;
      try {
        const result = await rpc('staff_planning');
        if (!active || current !== generation) return;
        // A mismatched server role must never expose planner controls to a worker.
        if (planner && !result.planner) throw new Error('Planerarbehörighet krävs.');
        // Clock reminders are resolved independently of pass acknowledgements in Min arbetstid.
        result.notifications = result.notifications.filter(n => !n.kind.startsWith('clock_'));
        data = result; render(); onData(result);
      } catch(error) { if (active && current === generation) message.textContent = ['PGRST202', '42883'].includes(error.code) ? 'Planeringskalendern blir tillgänglig när databasen har uppdaterats.' : error.message || 'Schemat kunde inte hämtas.'; }
    }
    async function mutate(action) {
      if (busy || !active) return;
      busy = true;message.textContent = 'Sparar…';
      element.querySelectorAll('button').forEach(b => {b.disabled=true;});
      try { await action(); await refresh(); if (active) { message.textContent='Sparat.'; await onChange(); } }
      catch(error) { if (active) message.textContent=error.message || 'Kunde inte spara. Dina uppgifter finns kvar.'; }
      finally { busy=false; if (active) { element.querySelectorAll('button').forEach(b=>{b.disabled=false;});const prev=element.querySelector('[data-plan-week="-1"]'),next=element.querySelector('[data-plan-week="1"]');if(prev)prev.disabled=week===0;if(next)next.disabled=week===7; } }
    }
    listen('change', event => {
      if (busy) return;
      if (event.target.matches('[data-plan-staff]')) {selectedStaff=event.target.value;render();}
      if (event.target.name==='allDay') { const interval=event.target.form.querySelector('[data-plan-interval]'); interval.hidden=event.target.checked; interval.querySelectorAll('input').forEach(i=>{i.disabled=event.target.checked;i.required=!event.target.checked;}); }
    });
    listen('click', event => {
      if (busy || !active) return;
      const target=event.target.closest('button');if(!target)return;
      if(target.hasAttribute('data-plan-refresh')) {void refresh();return;}
      if(target.dataset.planWeek) {week+=Number(target.dataset.planWeek);render();return;}
      if(target.dataset.planDelete) void mutate(()=>rpc('staff_delete_unavailability',{p_id:target.dataset.planDelete}));
      if(target.dataset.planConfirm) void mutate(()=>rpc('staff_confirm_assignment',{p_assignment_id:target.dataset.planConfirm,p_version:Number(target.dataset.version)}));
      if(target.dataset.planRelease && window.confirm('Ta bort tilldelningen?')) void mutate(()=>rpc('admin_release_staff_job',{p_job_id:target.closest('[data-plan-job]').dataset.planJob,p_staff_user_id:target.dataset.planRelease,p_reason:'Ändrad bemanning i planeringen'}));
    });
    listen('submit', event => {
      const form=event.target;if(!form.matches('[data-plan-block],[data-plan-assign],[data-plan-time]'))return;
      event.preventDefault(); if(busy || !active)return;
      const values=new FormData(form),jobId=form.closest('[data-plan-job]')?.dataset.planJob;
      if(form.hasAttribute('data-plan-block')) void mutate(()=>rpc('staff_save_unavailability',{p_day:form.closest('[data-plan-day]').dataset.planDay,p_all_day:values.has('allDay'),p_start:values.get('start')||null,p_end:values.get('end')||null}));
      if(form.hasAttribute('data-plan-assign')) void mutate(()=>rpc('admin_assign_staff_job',{p_job_id:jobId,p_staff_user_id:values.get('staff')}));
      if (form.hasAttribute('data-plan-time')) {
        const job = data.jobs.find(j => j.id === jobId);
        const common = {p_job_id: jobId, p_version: job.schedule_version, p_day: values.get('day')};
        const travel = values.get('travel');
        if (travel === '' && job.travel_minutes == null) {
          void mutate(() => rpc('admin_update_staff_schedule', {...common, p_start: values.get('start'), p_minutes: Number(values.get('minutes'))}));
        } else {
          void mutate(() => rpc('admin_update_staff_shift', {...common, p_arrival: values.get('start'), p_onsite: Number(values.get('minutes')), p_travel: travel === '' ? null : Number(travel)}));
        }
      }
    });
    const refreshWhenIdle = () => { if (active && !busy && !document.hidden && !element.querySelector('details[open]') && !element.contains(document.activeElement)) void refresh(); };
    const poll = window.setInterval(refreshWhenIdle, 30000);
    document.addEventListener('visibilitychange', refreshWhenIdle);
    return {refresh,hasData:()=>data!==null,clear(){active=false;++generation;cleanups.forEach(cleanup=>cleanup());window.clearInterval(poll);document.removeEventListener('visibilitychange',refreshWhenIdle);data=null;element.replaceChildren();}};
  }
  window.bergaStaffPlanning = {mount,localDay,localTime,addDay,label,shiftStart};
})();

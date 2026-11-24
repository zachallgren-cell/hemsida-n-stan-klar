/* ADM-02 shared work order: the server decides access and editing rights. */
(function () {
  'use strict';
  const escape = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
  const time = value => value ? new Date(value).toLocaleString('sv-SE',{timeZone:'Europe/Stockholm'}) : 'Okänt';
  const labels = {opens_inside:'Öppnas inifrån',outdoor_water:'Vatten utomhus',access:'Tillträde',home:'Kunden kan vara hemma'};
  const answers = {yes:'Ja',no:'Nej',unknown:'Vet inte',customer_home:'Kunden möter arbetslaget',accessible:'Arbetsområdet tillgängligt',contact_required:'Tillträdesdetaljer behöver kompletteras per telefon'};
  const kind = {reviewed:'Bokningen granskad',booking_changed:'Bokningsuppgifter ändrade',plan_saved:'Arbetsplan sparad',photo_customer:'Ny kundbild',photo_staff:'Personalens dokumentationsbild',staff_plan_changed:'Bemanning eller tid ändrad i personalplaneringen'};
  const fileIds = new WeakMap();
  function validateFiles(files, max = 5) {
    if (files.length > max) throw new Error(`Välj högst ${max} bilder åt gången.`);
    for (const file of files) {
      if (!['image/jpeg','image/png','image/webp'].includes(file.type)) throw new Error('Välj JPEG, PNG eller WebP.');
      if (!file.size || file.size > 5*1024*1024) throw new Error('Varje bild får vara högst 5 MB och får inte vara tom.');
    }
  }
  async function photoRequest(options, body) {
    const response = await fetch(options.endpoint,{method:'POST',headers:options.headers,body:JSON.stringify(body)});
    const data = await response.json().catch(()=>({}));
    if (!response.ok || data.error) throw new Error(data.error || 'Bilden kunde inte sparas. Försök igen.');
    return data;
  }
  async function upload(options) {
    validateFiles([options.file]);
    if (!fileIds.has(options.file)) fileIds.set(options.file,crypto.randomUUID());
    const base64 = await new Promise((resolve,reject)=>{
      const reader = new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('Bilden kunde inte läsas.'));reader.readAsDataURL(options.file);
    });
    return photoRequest(options,{action:'upload',bookingId:options.bookingId,token:options.token,photoId:fileIds.get(options.file),mime:options.file.type,base64});
  }
  async function rpc(client,name,args={}) {
    const {data,error} = await client.rpc(name,args);
    if(error) throw new Error(error.message || 'Arbetsordern kunde inte hämtas.');
    return data;
  }
  const fields = [ ['planned_people','Planerade personer',1,20],['manual_minutes','Martins tid på plats (minuter)',1,1440],['travel_minutes','Resa per person (minuter, separat)',0,1440],['packing_minutes','Packning per person (minuter, separat)',0,1440] ];
  const notes = [['method','Planerad metod'],['equipment','Särskild utrustning'],['caution','Extra försiktighet – fönster och moment'],['planning_note','Interna planeringsanteckningar']];
  async function mount(options) {
    const {element,client} = options;
    if(!element) return;
    element.classList.add('work-order');
    element.textContent='Hämtar arbetsorder…';
    try {
      const data = await rpc(client,options.jobId?'work_order_get_for_job':'work_order_get',options.jobId?{p_job_id:options.jobId}:{p_booking_id:options.bookingId});
      if (!element.isConnected) return;
      const b=data.booking, o=data.order, admin=data.isAdmin, bookingId=o.booking_id;
      const p=b.customer_practical || {}, overrides=o.practical_override || {};
      const lastReview=data.history.find(h=>h.kind==='reviewed');
      const changes=data.history.filter(h=>h.id>(lastReview?.id || 0) && ['booking_changed','photo_customer'].includes(h.kind));
      const minutes=o.manual_minutes ?? o.system_estimate?.onsite_minutes;
      const personHours=minutes && o.planned_people ? (minutes*o.planned_people/60).toLocaleString('sv-SE',{maximumFractionDigits:2})+' persontimmar på plats' : 'Persontimmar okända';
      element.innerHTML=`<h3>Arbetsorder</h3>
        <p class="wo-review"><strong>${o.reviewed_at?'Granskat av Martin':'Ogranskad bokning'}</strong>${o.reviewed_at?` · faktisk granskare: ${escape(data.history.find(h=>h.kind==='reviewed' && h.created_at===o.reviewed_at)?.actor_label || lastReview?.actor_label)} · ${escape(time(o.reviewed_at))}`:' · mål: inom två arbetsdagar och före utförande.'}</p>
        <p>${escape(o.review_comment || '')}</p>
        <div class="wo-grid"><p><strong>Kundkontakt</strong>${escape(b.customer_name)}<br><a href="tel:${escape(String(b.phone || '').replace(/[^+0-9]/g,''))}">${escape(b.phone || 'Telefon okänd')}</a><br>${escape(b.email || 'E-post okänd')}</p>
        <p><strong>Adress och tid</strong><a href="https://maps.google.com/?q=${encodeURIComponent([b.address,b.postal_code].filter(Boolean).join(' '))}" target="_blank" rel="noopener">${escape([b.address,b.postal_code].filter(Boolean).join(', ') || 'Adress okänd')}</a><br>${escape(b.booking_date)} · ${escape(b.booking_time)}</p>
        ${b.capacity_estimate?`<p><strong>Bokad kapacitet</strong>${escape(b.capacity_mode)} · ${escape(b.capacity_estimate.blockMinutes)} min på plats + ${escape(b.capacity_estimate.buffer)} min buffert${b.capacity_second_date?'<br>Andra dagen: '+escape(b.capacity_second_date):''}<br>${(b.window_groups||[]).map(g=>escape(g.count)+' bågar · '+escape(g.scope)+' · '+escape(g.opening)+' · spröjs '+escape(g.muntins)+' · höjd '+escape(g.height)).join('<br>')}</p>`:''}
        <p><strong>Pris och omfattning</strong>${b.price==null?'Pris okänt':escape(b.price)+' kr'}<br>${escape([b.housing_type,b.window_count,b.addons,b.service_scope,b.transport_type,b.sea_miles,b.coordinates].filter(Boolean).join(' · '))}</p>
        <p><strong>Kundens kommentar, höjd och kända skador</strong>${escape(b.message || 'Ej angivet – inte bedömt')}</p>
        <p><strong>Befintlig intern anteckning</strong>${escape(b.internal_note || 'Ej angivet')}</p></div>
        <h4>Praktiska förutsättningar</h4><div class="wo-grid">${Object.entries(labels).map(([key,label])=>`<p><strong>${escape(label)}</strong>Kundens original: ${escape(answers[p[key]] || 'Okänt / ej efterfrågat')}${overrides[key]?`<br>Intern komplettering: ${escape(answers[overrides[key]])}`:''}</p>`).join('')}</div>
        <h4>Tid och bemanning</h4><p>Systemförslag: ${o.system_estimate?escape(o.system_estimate.onsite_minutes)+' min på plats för '+escape(o.system_estimate.people)+' personer':'Tidsunderlag saknas'}<br>Planerat: ${o.planned_people?escape(o.planned_people)+' personer':'Antal personer okänt'} · ${minutes?escape(minutes)+' min på plats':'Tid på plats okänd'}${o.manual_minutes?' (Martins justering)':''}<br><strong>${escape(personHours)}</strong><br>Resa: ${o.travel_minutes==null?'okänd':escape(o.travel_minutes)+' min/person'} · packning: ${o.packing_minutes==null?'okänd':escape(o.packing_minutes)+' min/person'}. Dessa ingår inte i tiden på plats.</p>
        <p>Tilldelade: ${escape(data.staff.map(s=>s.name).join(', ') || 'Ingen tilldelad')}</p>
        <div class="wo-grid">${notes.map(([key,label])=>`<p><strong>${label}</strong>${escape(o[key] || 'Ej planerat / ej bedömt')}</p>`).join('')}</div>
        <h4>Bilder</h4><div class="wo-photos">${data.photos.map(photo=>`<button type="button" class="wo-photo" data-photo="${escape(photo.id)}"><img alt="${photo.source==='customer'?'Kundbild inför jobbet':'Personalens dokumentation'}" loading="lazy"><span>${photo.source==='customer'?'Kundbild inför jobbet':'Personalens dokumentation'}<br>${escape(photo.uploader_label)} · ${escape(time(photo.created_at))}<br>Förstora</span></button>`).join('') || '<p>Inga bilder bifogade.</p>'}</div>
        <label>Komplettera med dokumentationsbilder<input type="file" data-wo-files accept="image/jpeg,image/png,image/webp" multiple></label><button type="button" data-wo-upload>Ladda upp bilder</button><p>JPEG, PNG eller WebP. Högst 5 MB per bild, 5 åt gången. Personalbilder återställer inte bokningsgranskningen.</p>
        ${admin?`<details open><summary>Martins arbetsplan och bokningsgranskning</summary><div class="wo-editor">
        <div class="wo-grid">${fields.map(([key,label,min,max])=>`<label>${label}<input type="number" data-field="${key}" min="${min}" max="${max}" step="1" value="${escape(o[key] ?? '')}" placeholder="Okänt"></label>`).join('')}${notes.map(([key,label])=>`<label>${label}<textarea data-field="${key}" maxlength="3000" rows="3">${escape(o[key] || '')}</textarea></label>`).join('')}
        ${Object.entries(labels).map(([key,label])=>`<label>Intern komplettering: ${label}<select data-practical="${key}"><option value="">Ingen komplettering</option>${(key==='access'?['unknown','customer_home','accessible','contact_required']:['unknown','yes','no']).map(v=>`<option value="${v}" ${overrides[key]===v?'selected':''}>${answers[v]}</option>`).join('')}</select></label>`).join('')}</div>
        <p>Tomma planeringsfält betyder att uppgiften inte är planerad eller bedömd. Tillträdeshemligheter lämnas per telefon.</p>
        <label>Granskningskommentar<textarea data-field="review_comment" maxlength="3000">${escape(o.review_comment || '')}</textarea></label>
        <button type="button" data-wo-save>Spara arbetsplan och beräkna förslag</button> <button type="button" data-wo-review>Spara + Granskat av Martin</button><p>Markeringen avser bokningsgranskningen. Den säger inget om färdig bemanning eller utfört jobb.</p>
        <div data-wo-staff></div></div></details>
        <details><summary>Konfigurera tidsunderlag för denna bostad och omfattning</summary><p>Inga produktionsvärden är förifyllda. Ange verksamhetens fastställda persontid per fönster för ${escape(b.housing_type)} / ${escape(b.service_scope)}. Fast tid avser arbete på plats, före separat resa och packning. En regel används bara vid exakt matchning.</p><label>Personminuter per fönster utan spröjs<input type="number" data-rule="regular" min="0.01" max="1440" step="0.01"></label><label>Personminuter per fönster med spröjs<input type="number" data-rule="muntins" min="0.01" max="1440" step="0.01"></label><label>Fast persontid på plats (minuter)<input type="number" data-rule="fixed" min="0" max="1440" step="0.01"></label><button type="button" data-wo-rule>Spara regel</button><p data-rule-current></p></details>`:''}
        <details ${changes.length?'open':''}><summary>Ändringar sedan senaste granskningen (${changes.length})</summary>${changes.map(historyMarkup).join('') || '<p>Inga registrerade ändringar.</p>'}</details>
        <details><summary>Gransknings- och ändringshistorik</summary>${data.history.map(historyMarkup).join('') || '<p>Ingen historik registrerad. Äldre granskningar är okända.</p>'}</details>
        <p data-wo-message role="status" aria-live="polite"></p>`;
      const message=element.querySelector('[data-wo-message]');
      async function authOptions() {
        const {data:session}=await client.auth.getSession();
        if(!session.session) throw new Error('Logga in igen.');
        return {endpoint:options.endpoint,headers:{Authorization:'Bearer '+session.session.access_token,apikey:options.anonKey,'Content-Type':'application/json'},bookingId};
      }
      async function signed(id) {return (await photoRequest(await authOptions(),{action:'sign',bookingId,photoId:id})).url;}
      element.querySelectorAll('[data-photo]').forEach(button=>{
        signed(button.dataset.photo).then(url=>{if(button.isConnected)button.querySelector('img').src=url;}).catch(()=>{button.querySelector('img').alt='Förhandsvisning kunde inte hämtas. Tryck för nytt försök.';});
        button.addEventListener('click',async()=>{
          try {
            const url=await signed(button.dataset.photo);
            const dialog=document.createElement('dialog');dialog.className='wo-lightbox';
            const close=document.createElement('button');close.type='button';close.textContent='Stäng bild';
            const img=document.createElement('img');img.src=url;img.alt=button.querySelector('img').alt;
            dialog.append(close,img);document.body.append(dialog);dialog.addEventListener('close',()=>dialog.remove());close.onclick=()=>dialog.close();dialog.showModal();close.focus();
          } catch(error){message.textContent=error.message;}
        });
      });
      element.querySelector('[data-wo-upload]').onclick=async(event)=>{
        const button=event.currentTarget;button.disabled=true;
        try {
          const files=[...element.querySelector('[data-wo-files]').files];validateFiles(files);
          if(!files.length)throw new Error('Välj minst en bild.');
          for(const file of files)await upload({...await authOptions(),file});
          // Preserve unsaved plan values: reload only when the editor is clean.
          if(element.dataset.dirty==='true'){message.textContent='Bilderna är sparade. Din osparade arbetsplan finns kvar. Spara planen för att uppdatera bildlistan.';}
          else await mount(options);
        }catch(error){message.textContent=error.message;}finally{button.disabled=false;}
      };
      if(admin){
        element.querySelectorAll('[data-field],[data-practical]').forEach(input=>input.addEventListener('input',()=>{element.dataset.dirty='true';}));
        async function save(review,button){
          const inputs=[...element.querySelectorAll('[data-field]')];if(inputs.some(i=>!i.reportValidity()))return;
          const values=Object.fromEntries(inputs.map(i=>[i.dataset.field,i.value]));
          values.practical_override=Object.fromEntries([...element.querySelectorAll('[data-practical]')].filter(i=>i.value).map(i=>[i.dataset.practical,i.value]));
          button.disabled=true;
          try {await rpc(client,'work_order_save',{p_booking_id:bookingId,p_revision:o.revision,p_data:values,p_review:review});delete element.dataset.dirty;await mount(options);options.onSaved?.();}
          catch(error){message.textContent=error.message;}finally{button.disabled=false;}
        }
        element.querySelector('[data-wo-save]').onclick=e=>save(false,e.currentTarget);
        element.querySelector('[data-wo-review]').onclick=e=>save(true,e.currentTarget);
        element.querySelector('[data-wo-rule]').onclick=async(e)=>{
          const inputs=[...element.querySelectorAll('[data-rule]')];
          if(inputs.some(i=>i.value==='' || !i.reportValidity())){message.textContent='Fyll i alla tre fastställda tidsvärden.';return;}
          e.currentTarget.disabled=true;
          try {await rpc(client,'work_order_set_time_rule',{p_housing:b.housing_type,p_scope:b.service_scope,p_regular:Number(inputs[0].value),p_muntins:Number(inputs[1].value),p_fixed:Number(inputs[2].value)});message.textContent='Regeln är sparad. Spara arbetsplanen för att beräkna och spara ett nytt systemförslag.';}
          catch(error){message.textContent=error.message;}finally{e.target.disabled=false;}
        };
        const rules=await client.from('work_order_time_rules').select('*').eq('housing_type',b.housing_type).eq('service_scope',b.service_scope);
        if(rules.data?.[0]) {const rule=rules.data[0];['regular','muntins','fixed'].forEach((key,i)=>element.querySelector(`[data-rule="${key}"]`).value=[rule.regular_person_minutes,rule.muntins_person_minutes,rule.fixed_person_minutes][i]);element.querySelector('[data-rule-current]').textContent='Senast uppdaterad: '+time(rule.updated_at);}
        const staffing=element.querySelector('[data-wo-staff]');
        if(!data.staffJobId){
          staffing.innerHTML='<button type="button" data-create-staff>Skapa personalpass från bokningen</button>';
          staffing.querySelector('button').onclick=async(e)=>{
            if(element.dataset.dirty==='true'){message.textContent='Spara arbetsplanen före nytt personalpass.';return;}
            e.target.disabled=true;
            try {await rpc(client,'admin_upsert_staff_job_from_booking',{p_booking_id:bookingId,p_estimated_minutes:minutes ?? null,p_required_staff:o.planned_people ?? 1});await mount(options);}
            catch(error){message.textContent=error.message;e.target.disabled=false;}
          };
        }else{
          const {data:members,error}=await client.from('staff_profiles').select('user_id,display_name,status').eq('status','active').order('display_name');
          if(error){message.textContent='Personallistan kunde inte hämtas.';return;}
          staffing.innerHTML=`<label>Tilldela befintlig medarbetare<select data-member><option value="">Välj medarbetare</option>${(members || []).filter(m=>!data.staff.some(s=>s.id===m.user_id)).map(m=>`<option value="${escape(m.user_id)}">${escape(m.display_name)}</option>`).join('')}</select></label><button type="button" data-assign>Tilldela</button>${data.staff.map(s=>`<button type="button" data-release="${escape(s.id)}">Frigör ${escape(s.name)}</button>`).join('')}<p>Spara planerat antal personer före tilldelning. Befintlig paxning och bemanning används.</p>`;
          staffing.querySelectorAll('button').forEach(button=>button.onclick=async()=>{
            if(element.dataset.dirty==='true'){message.textContent='Spara arbetsplanen före ändrad bemanning.';return;}
            button.disabled=true;
            try{const id=button.dataset.release || staffing.querySelector('select').value;if(!id)throw new Error('Välj en medarbetare.');await rpc(client,button.dataset.release?'admin_release_staff_job':'admin_assign_staff_job',{p_job_id:data.staffJobId,p_staff_user_id:id});await mount(options);}
            catch(error){message.textContent=error.message;button.disabled=false;}
          });
        }
      }
    }catch(error){element.textContent=error.message;}
  }
  function historyValue(key,value){
    if(value===null || value===undefined || value==='')return 'Okänt / ej angivet';
    if(['practical_override','customer_practical'].includes(key))return Object.entries(value).map(([k,v])=>(labels[k] || k)+': '+(answers[v] || v)).join(' · ') || 'Ingen komplettering';
    if(key==='system_estimate')return value.onsite_minutes+' min på plats för '+value.people+' personer';
    return String(value);
  }
  function historyMarkup(h){
    const fieldLabels={...labels,...Object.fromEntries(notes),...Object.fromEntries(fields.map(([key,label])=>[key,label])),housing_type:'Bostad / våningar',window_count:'Fönsterantal',addons:'Spröjs och fönster',service_scope:'Omfattning',transport_type:'Transport',sea_miles:'Sjömil',coordinates:'Plats för båttransport',message:'Kundkommentar',customer_practical:'Kundens praktiska uppgifter',practical_override:'Interna kompletteringar',booking_date:'Besöksdatum',booking_time:'Starttid',address:'Adress',postal_code:'Postnummer',system_estimate:'Systemförslag',review_comment:'Granskningskommentar'};
    let details='';
    if(['booking_changed','plan_saved'].includes(h.kind)){
      const before=h.details.before || {},after=h.details.after || {};
      details=Object.entries(after).filter(([key,value])=>fieldLabels[key] && JSON.stringify(value)!==JSON.stringify(before[key])).map(([key,value])=>`<p><strong>${escape(fieldLabels[key])}</strong><br>Tidigare: ${escape(historyValue(key,before[key]))}<br>Nu: ${escape(historyValue(key,value))}</p>`).join('');
    }else if(h.kind==='reviewed')details=`<p>${escape(h.details.comment || 'Ingen granskningskommentar')}</p>`;
    else if(h.kind==='staff_plan_changed')details=`<p>${escape(h.details.people)} planerade personer · ${escape(h.details.onsite_minutes ?? 'Okänd')} min på plats.</p>`;
    return `<article class="wo-history"><strong>${escape(kind[h.kind] || h.kind)}</strong> · ${escape(h.actor_label)} · ${escape(time(h.created_at))}${details}</article>`;
  }
  async function queue({element,client,open}){
    if(!element)return;
    try{
      const rows=await rpc(client,'work_order_review_queue');
      const pending=rows.filter(r=>!r.reviewed_at);
      element.innerHTML=`<details><summary>Ogranskade bokningar (${pending.length})</summary><p>Granska inom två arbetsdagar och före utförande. ${pending.some(r=>r.due_at && new Date(r.due_at)<new Date())?'Det finns förfallna granskningar.':''}</p>${pending.map(r=>`<button type="button" data-review-booking="${escape(r.booking_id)}">${escape(r.name)} · ${escape(r.date)}${r.due_at?' · senast '+escape(time(r.due_at)):''}</button>`).join('')}</details>`;
      element.querySelectorAll('[data-review-booking]').forEach(b=>b.onclick=()=>open(b.dataset.reviewBooking,b));
      const settings=await rpc(client,'work_order_review_settings');
      const box=document.createElement('details');
      box.innerHTML=`<summary>Ansvarig för bokningsgranskning${settings.reviewer?'':' – Martins konto behöver väljas'}</summary><label>Martins adminkonto<select><option value="">Välj befintligt konto</option>${(settings.admins || []).map(a=>`<option value="${escape(a.id)}" ${a.id===settings.reviewer?'selected':''}>${escape(a.label)}</option>`).join('')}</select></label><button type="button">Spara ansvarig</button><p role="status"></p><p>Granskningsbehov visas som uppgifter i befintlig Uppföljning, tilldelade detta konto.</p>`;
      element.append(box);
      box.querySelector('button').onclick=async()=>{try{await rpc(client,'work_order_review_settings',{p_reviewer:box.querySelector('select').value || null,p_save:true});box.querySelector('[role="status"]').textContent='Ansvarig sparad.';}catch(error){box.querySelector('[role="status"]').textContent=error.message;}};
    }catch(error){element.textContent='Bokningsgranskning: '+error.message;}
  }
  function clear(){document.querySelectorAll('.wo-lightbox').forEach(dialog=>{if(dialog.open)dialog.close();dialog.remove();});}
  window.bergaWorkOrder={mount,queue,upload,validateFiles,clear};
})();

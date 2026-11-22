const statuses = ['Ny','Pågår','Väntar på kund','Bokad','Avslutad'];
const escape = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
export const inquiryToday = () => new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Stockholm',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
export const inquiryOverdue = (row,today=inquiryToday()) => Boolean(row.follow_up_date && row.follow_up_date<today && !['Bokad','Avslutad'].includes(row.status));
export function initInquiries({supabase,root,openBooking,getBookingCustomers=()=>[],navigate=url=>{if(!window.open(url,'_blank'))throw new Error('Bokningsfliken kunde inte öppnas. Tillåt popupfönster och försök igen.');}}) {
 root.innerHTML = `<header class="view-heading"><div><p class="eyebrow">CRM</p><h1>Förfrågningar</h1><p>Kontakt, överlämning och uppföljning före bokning.</p></div><button class="button button-primary" data-new>+ Ny förfrågan</button></header>
 <p data-config role="status"></p><section class="surface inquiry-notices"><h2>Dina notiser</h2><div data-notices></div></section>
 <section class="surface"><div class="list-toolbar"><label>Sök <input type="search" data-search placeholder="Namn, kontakt eller önskemål"></label><label>Visa <select data-filter><option value="all">Alla ärenden</option><option value="mine">Mina ärenden</option><option value="overdue">Förfallna uppföljningar</option>${statuses.map(s=>`<option>${s}</option>`).join('')}</select></label><button class="button button-secondary" data-refresh>Uppdatera</button></div><p data-message role="status" aria-live="polite"></p><div class="data-table-wrap" data-list></div></section>
 <dialog class="inquiry-dialog" aria-labelledby="inquiryTitle"><header class="drawer-header"><h2 id="inquiryTitle">Förfrågan</h2><button type="button" class="button button-secondary" data-close>Stäng</button></header><form class="admin-form"><fieldset class="inquiry-fields" aria-label="Förfrågans uppgifter"></fieldset><p data-detail-message role="status" aria-live="polite"></p><div class="inquiry-actions"><button type="submit" class="button button-primary">Spara</button><button type="button" class="button button-secondary" data-create-booking>Skapa bokning</button><button type="button" class="button button-secondary" data-view-booking hidden>Visa bokning</button></div></form><section><h3>Historik</h3><div data-history></div></section></dialog>`;
 const $=s=>root.querySelector(s), dialog=$('dialog'), form=$('form'), message=$('[data-message]'), detailMessage=$('[data-detail-message]');
 let authorized=false,generation=0,rows=[],customers=[],owners=[],userId='',selected=null,dirty=false,saving=false,loading=false,timer=null,notifications=[];
 const report=error=>{message.textContent=error?.message || String(error);};
 const check=result=>{if(result.error) throw new Error(result.error.message);return result.data;};
 const mine = row => owners.some(o=>o.label===row.responsible && o.user_id===userId);
 function render() {
  const tab=document.querySelector('[data-admin-view="inquiries"]');
  const unread=notifications.filter(n=>!n.read_at).length;
  if(tab && tab.dataset.inquiryUnread!==String(unread)){tab.dataset.inquiryUnread=String(unread);tab.innerHTML=`<span aria-hidden="true">↗</span>Förfrågningar${unread ? ` (${unread})` : ''}`;}
  const query=$('[data-search]').value.trim().toLocaleLowerCase('sv-SE'),filter=$('[data-filter]').value;
  const visible=rows.filter(r=>[r.name,r.email,r.phone,r.request,r.next_step].join(' ').toLocaleLowerCase('sv-SE').includes(query) && (filter==='all'||(filter==='mine'?mine(r):filter==='overdue'?inquiryOverdue(r):r.status===filter)));
  $('[data-list]').innerHTML=visible.length?`<table class="admin-table"><thead><tr><th>Kund</th><th>Kanal</th><th>Ansvarig</th><th>Status</th><th>Nästa steg</th><th>Uppföljning</th></tr></thead><tbody>${visible.map(r=>`<tr><td class="primary-cell"><button class="button button-secondary" data-open="${escape(r.id)}">${escape(r.name)}</button><span>${escape(r.phone||r.email)}</span></td><td>${escape(r.channel)}</td><td>${escape(r.responsible)}</td><td>${escape(r.status)}</td><td>${escape(r.next_step||'–')}</td><td>${escape(r.follow_up_date||'–')}${inquiryOverdue(r)?'<strong class="inquiry-overdue">Förfallen</strong>':''}</td></tr>`).join('')}</tbody></table>`:'<p class="empty-state">Inga förfrågningar matchar ditt urval.</p>';
  $('[data-notices]').innerHTML=notifications.filter(n=>!n.read_at).map(n=>`<div class="task-item"><span class="task-copy">${n.kind==='assignment'?'Du har fått ansvar för':'Dags att följa upp'} <strong>${escape(rows.find(r=>r.id===n.inquiry_id)?.name||'förfrågan')}</strong></span><button class="button button-secondary" data-notice="${escape(n.id)}">Öppna</button></div>`).join('')||'<p>Inga olästa notiser.</p>';
 }
 async function refresh() {
  if(!authorized||loading)return;
  loading=true;const current=generation;
  try {
   check(await supabase.rpc('inquiry_refresh_notifications'));
   const results=await Promise.all([supabase.from('inquiries').select('*').order('created_at',{ascending:false}),supabase.from('inquiry_notifications').select('*').order('created_at',{ascending:false}),supabase.from('job_application_assignees').select('label,user_id'),supabase.from('customers').select('id,display_name,email,phone').order('display_name'),supabase.auth.getUser()]);
   if(!authorized||current!==generation)return;
   rows=check(results[0])||[]; notifications=check(results[1])||[]; owners=check(results[2])||[]; customers=check(results[3])||[];userId=check(results[4])?.user?.id||'';
   $('[data-config]').textContent=owners.find(o=>o.label==='Zacke')?.user_id?'':'Zacke är standardansvarig. Hans adminkonto behöver kopplas i den befintliga ansvarigkonfigurationen innan han kan få personliga notiser.';
   message.textContent=`${rows.length} förfrågningar`;render();
  } catch(error){if(authorized&&current===generation)report(error);} finally {loading=false;}
 }
 const field=(label,name,value,type='text',max=2000,required=false)=>`<label>${label}<input name="${name}" type="${type}" value="${escape(value)}" maxlength="${max}" ${required?'required':''}></label>`;
 const options=(values,value)=>values.map(v=>`<option ${v===value?'selected':''}>${escape(v)}</option>`).join('');
 async function open(row) {
  if(!authorized)return;
  selected=row?{...row}:{id:crypto.randomUUID(),revision:0,status:'Ny',responsible:'Zacke',channel:'Telefon'};dirty=false;
  const r=selected;
  const bookingCustomers=getBookingCustomers().filter(b=>!customers.some(c=>(c.email&&b.email&&c.email.toLowerCase()===b.email.toLowerCase())||(c.phone&&c.phone===b.phone)));
  $('.inquiry-fields').innerHTML=`<label class="inquiry-wide">Befintligt kundkort<select name="customer_id"><option value="">Ingen koppling</option>${customers.map(c=>`<option value="${escape(c.id)}" ${c.id===r.customer_id?'selected':''}>${escape(c.display_name)} · ${escape(c.email||c.phone||'')}</option>`).join('')}${bookingCustomers.map(b=>`<option value="booking:${escape(b.id)}">${escape(b.customer_name)} · ${escape(b.email||b.phone||'')}</option>`).join('')}</select></label>${field('Namn','name',r.name,'text',100,true)}${field('Mejl','email',r.email,'email',254)}${field('Telefon','phone',r.phone,'tel',30)}<label>Kanal<select name="channel">${options(['Telefon','Mejl','DM','Annat'],r.channel)}</select></label><label>Ansvarig<select name="responsible">${options(owners.map(o=>o.label),r.responsible)}</select></label><label>Status<select name="status">${options(statuses.filter(s=>s!=='Bokad'||r.status==='Bokad'),r.status)}</select></label>${field('Uppföljningsdatum (rensa när hanterat)','follow_up_date',r.follow_up_date,'date')}<label class="inquiry-wide">Vad vill kunden ha?<textarea name="request" maxlength="5000" required>${escape(r.request)}</textarea></label><label class="inquiry-wide">Nästa steg<textarea name="next_step" maxlength="2000">${escape(r.next_step)}</textarea></label><label class="inquiry-wide">Anteckningar<textarea name="notes" maxlength="10000">${escape(r.notes)}</textarea></label>`;
  detailMessage.textContent='';$('[data-history]').textContent=r.revision?'Hämtar historik…':'Inget sparat ännu.';
  $('[data-create-booking]').hidden=!r.revision||['Bokad','Avslutad'].includes(r.status);
  $('[data-view-booking]').hidden=r.status!=='Bokad';
  if(!dialog.open)dialog.showModal();form.elements.name.focus();
  if(!r.revision)return;
  const current=generation,id=r.id;
  try {const result=check(await supabase.from('inquiry_history').select('*').eq('inquiry_id',id).order('revision',{ascending:false}));
   if(!authorized||current!==generation||selected?.id!==id)return;
   $('[data-history]').innerHTML=(result||[]).map(h=>`<details><summary>${escape(new Date(h.occurred_at).toLocaleString('sv-SE',{timeZone:'Europe/Stockholm'}))} · ${escape(h.snapshot.status)} · ${escape(h.snapshot.responsible)} · ${escape(owners.find(o=>o.user_id===h.actor_id)?.label||'Bokningsflödet / admin')}</summary><p>${escape(h.snapshot.request)}</p><p>Nästa steg: ${escape(h.snapshot.next_step)}</p><p>Uppföljning: ${escape(h.snapshot.follow_up_date||'–')}</p><p class="inquiry-notes">${escape(h.snapshot.notes)}</p></details>`).join('');
  }catch(error){if(authorized&&selected?.id===id)detailMessage.textContent=error.message;}
 }
 function close(){if(saving)return;if(dirty&&!window.confirm('Stäng utan att spara ändringarna?'))return;dialog.close();selected=null;dirty=false;}
 form.addEventListener('input',()=>{dirty=true;});
 form.addEventListener('change',event=>{
  dirty=true;if(event.target.name!=='customer_id')return;
  const value=event.target.value;
  const booking=value.startsWith('booking:')?getBookingCustomers().find(b=>String(b.id)===value.slice(8)):null;
  const c=booking?{display_name:booking.customer_name,email:booking.email,phone:booking.phone}:customers.find(c=>c.id===value);if(!c)return;
  form.elements.name.value=c.display_name;form.elements.email.value=c.email||'';form.elements.phone.value=c.phone||'';
 });
 form.addEventListener('submit',async event=>{
  event.preventDefault();if(saving||!authorized||!form.reportValidity())return;
  if(!form.elements.email.value.trim()&&!form.elements.phone.value.trim()){detailMessage.textContent='Ange mejl eller telefon.';return;}
  const pendingValues=Object.fromEntries(new FormData(form));
  saving=true;$('.inquiry-fields').disabled=true;form.querySelector('[type=submit]').disabled=true;const current=generation;
  try {const data=pendingValues;
   if(data.customer_id?.startsWith('booking:')){data.booking_customer_id=data.customer_id.slice(8);data.customer_id='';}
   const saved=check(await supabase.rpc('inquiry_save',{p_id:selected.id,p_revision:selected.revision,p_data:data}));
   if(!authorized||current!==generation)return;if(!saved?.id)throw new Error('Servern kunde inte bekräfta sparningen. Försök igen.');dirty=false;await refresh();await open(saved);detailMessage.textContent='Förfrågan sparad.';
  }catch(error){if(authorized&&current===generation)detailMessage.textContent=error.message;}finally{saving=false;$('.inquiry-fields').disabled=false;form.querySelector('[type=submit]').disabled=false;}
 });
 $('[data-create-booking]').addEventListener('click',async()=>{
  if(saving||!selected||!authorized)return;
  if(dirty){detailMessage.textContent='Spara dina ändringar innan du skapar bokningen.';return;}
  saving=true;const current=generation;
  try {const data=check(await supabase.rpc('inquiry_prepare_booking',{p_id:selected.id}));if(!authorized||current!==generation)return;
   if(!data?.token||data.inquiry?.id!==selected.id)throw new Error('Bokningskopplingen kunde inte öppnas. Försök igen.');
   sessionStorage.setItem('bergaInquiryBooking',JSON.stringify(data));navigate(`bokning.html?inquiry=${encodeURIComponent(selected.id)}`);
  }catch(error){if(authorized&&current===generation)detailMessage.textContent=error.message;}finally{saving=false;}
 });
 $('[data-view-booking]').addEventListener('click',async()=>{
  if(!authorized||!selected||saving)return;const current=generation;
  try{const result=check(await supabase.from('bookings').select('id').eq('inquiry_id',selected.id).single());if(!authorized||current!==generation)return;close();await openBooking(String(result.id));}catch(error){detailMessage.textContent=error.message;}
 });
 root.addEventListener('click',async event=>{
  const target=event.target.closest('button');if(!target||!authorized||saving)return;
  if(target.hasAttribute('data-new'))open();
  if(target.hasAttribute('data-close'))close();
  if(target.hasAttribute('data-refresh'))refresh();
  if(target.dataset.open)open(rows.find(r=>r.id===target.dataset.open));
  if(target.dataset.notice){const n=notifications.find(n=>n.id===target.dataset.notice);if(!n)return;const current=generation;try{check(await supabase.rpc('inquiry_read_notification',{p_id:n.id}));if(!authorized||current!==generation)return;n.read_at=new Date().toISOString();render();open(rows.find(r=>r.id===n.inquiry_id));}catch(error){report(error);}}
 });
 dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refresh();});
 $('[data-search]').addEventListener('input',render);$('[data-filter]').addEventListener('change',render);
 return {
  load(view){root.classList.toggle('hidden',!authorized||view!=='inquiries');if(authorized&&view==='inquiries')void refresh();},
  setAuthorized(value){if(value===authorized)return;authorized=value;generation++;
   if(value){void refresh();timer=setInterval(()=>void refresh(),60_000);}else{clearInterval(timer);rows=[];notifications=[];customers=[];owners=[];selected=null;dirty=false;dialog.close();form.reset();$('.inquiry-fields').innerHTML='';$('[data-history]').textContent='';root.classList.add('hidden');$('[data-list]').innerHTML='';$('[data-notices]').innerHTML='';$('[data-config]').textContent='';message.textContent='';detailMessage.textContent='';const tab=document.querySelector('[data-admin-view="inquiries"]');if(tab){delete tab.dataset.inquiryUnread;tab.innerHTML='<span aria-hidden="true">↗</span>Förfrågningar';}sessionStorage.removeItem('bergaInquiryBooking');}
  }
 };
}

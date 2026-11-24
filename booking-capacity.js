// Capacity is derived from the existing customer form. No customer-facing model editor.
(() => {
 window.bergaCapacity=({form,getHeaders,getScope,getOpening,getAccess,getCounts,onChange,getInquiry,getInvitation})=>{
 const byId=id=>document.getElementById(id);
 const root=document.createElement('div');root.className='booking-availability-message';root.hidden=true;
 root.innerHTML='<p data-availability-message role="status" aria-live="polite"></p><label data-day-pairs hidden>Välj två besöksdagar<select data-pairs><option value="">Välj dagar</option></select></label><button type="button" class="button button-secondary" data-request-visit hidden>Skicka förfrågan</button>';
 root.insertAdjacentHTML('beforeend','<p class="field-help" data-route-attribution hidden>Restidsunderlag från <a href="https://www.geoapify.com/">Geoapify</a> · Kartdata © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap-bidragsgivare</a></p>');
 (byId('calendarCard')||form.querySelector('[data-booking-step="1"]')).prepend(root);
 const $=selector=>root.querySelector(selector);
 let enabled=false,bookingOpen=false,initialized=false,ready=false,result=null,searchKey='',mode='block',secondDate='',generation=0,timer,from='';
 const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Stockholm',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(Date.now()+2*86400000));
 from=today();
 const request=async(name,body)=>{const r=await fetch(`https://xeyippgcoqfskcmqzazx.supabase.co/rest/v1/rpc/${name}`,{method:'POST',headers:getHeaders(),body:JSON.stringify(body),cache:'no-store'});const data=await r.json();if(!r.ok)throw Error(data.message||'Lediga tider kunde inte hämtas.');return data;};
 function groups(){
 const assessment=getInquiry()?.capacity_assessment;
 if(assessment?.groups)return assessment.groups;
 const counts=getCounts(),scope=getScope(),opening=getOpening();
 const common={scope,opening:opening!=='unknown'?opening:(byId('windowOpening')?.value||'unknown'),height:byId('windowHeight')?.value||'unknown',access:getAccess()};
 return [...(counts.regular>0?[{...common,count:counts.regular,muntins:'no'}]:[]),...(counts.muntins>0?[{...common,count:counts.muntins,muntins:'yes'}]:[])];
 }
 const postal=()=>byId('postalCode')?.value.replace(/\s/g,'')||'';
 const transport=()=>form.querySelector('[name="transportType"]:checked')?.value||'Fastland';
 const inputKey=()=>JSON.stringify({groups:groups(),address:byId('location')?.value.trim(),scope:getScope(),postal:postal(),transport:transport(),from});
 function invalidate(){if(!enabled)return;generation++;ready=false;result=null;secondDate='';$('[data-day-pairs]').hidden=true;onChange();clearTimeout(timer);timer=setTimeout(()=>void refresh(),350);}
 async function refresh(){
 if(!enabled)return;clearTimeout(timer);
 if(byId('calendarCard')?.closest('[data-booking-step]')?.hidden)return;
 const token=++generation;ready=false;result=null;onChange();
 $('[data-route-attribution]').hidden=true;
 if(!groups().length||!getScope()||!byId('location')?.value.trim()||!/^1\d{4}$/.test(postal())){$('[data-availability-message]').textContent='Fyll i tjänst och adress först, så visar vi lediga tider för ditt besök.';$('[data-request-visit]').hidden=true;return;}
 $('[data-availability-message]').textContent='Hämtar lediga tider för ditt besök…';
 try{
 const to=new Date(from+'T12:00:00Z');to.setUTCDate(to.getUTCDate()+60);
 const assessment=getInquiry()?.capacity_assessment;
 let data;
 for(const candidate of assessment?.mode?[assessment.mode]:['block','day','two_days']){
 const args={p_groups:groups(),p_address:byId('location').value.trim(),p_scope:getScope(),p_mode:candidate,p_from:from,p_to:to.toISOString().slice(0,10),p_inquiry_token:getInquiry()?.token||null};
 if(candidate==='block'){
 const response=await fetch('https://xeyippgcoqfskcmqzazx.functions.supabase.co/capacity-availability',{method:'POST',headers:getHeaders(),cache:'no-store',body:JSON.stringify({...args,postalCode:postal(),transportType:transport()})}).catch(()=>null);
 if(token!==generation)return;
 data=response?.ok?await response.json():await request('capacity_availability',args);
 }else data=await request('capacity_availability',args);
 if(token!==generation)return;
 if((data.slots?.length||data.days?.length||data.pairs?.length)){mode=candidate;break;}
 }
 result=data;searchKey=inputKey();ready=true;
 const offered=Boolean(data.slots?.length||data.days?.length||data.pairs?.length);
 $('[data-route-attribution]').hidden=data.routingProvider!=='geoapify'||!data.slots?.length;
 $('[data-day-pairs]').hidden=!offered||mode!=='two_days';
 $('[data-pairs]').replaceChildren(new Option('Välj dagar',''),...(data.pairs||[]).map((p,i)=>new Option(`${p.date} och ${p.secondDate}`,String(i))));
 $('[data-request-visit]').hidden=offered;
 $('[data-availability-message]').textContent=offered?(mode==='block'?'Välj en ledig dag och starttid.':mode==='day'?'För ditt besök avsätter vi en hel arbetsdag. Välj en ledig dag.':'För ditt besök avsätter vi två arbetsdagar. Välj ett ledigt dagpar.'):'Vi behöver stämma av omfattningen eller hitta en lämplig tid. Skicka uppgifterna som en förfrågan så återkommer vi.';
 onChange({anchor:data.slots?.[0]?.date||data.days?.[0]||data.pairs?.[0]?.date||from});
 }catch(error){if(token===generation){$('[data-availability-message]').textContent='Lediga tider kunde inte hämtas. Försök igen eller skicka en förfrågan.';$('[data-request-visit]').hidden=false;}}
 }
 $('[data-pairs]').onchange=event=>{const pair=event.target.value===''?null:result?.pairs?.[Number(event.target.value)];secondDate=pair?.secondDate||'';onChange(pair||null);};
 $('[data-request-visit]').onclick=async()=>{
 const button=$('[data-request-visit]');button.disabled=true;
 try{
 const name=byId('name').value.trim(),email=byId('email').value.trim(),phone=byId('phone').value.trim();
 if(name.length<2||(!email&&!phone)||!byId('consent').checked)throw Error('Fyll i kontaktuppgifterna och godkänn hanteringen av dina uppgifter först.');
 const response=await fetch('https://xeyippgcoqfskcmqzazx.functions.supabase.co/capacity-inquiry',{method:'POST',headers:getHeaders(),body:JSON.stringify({name,email,phone,request:byId('message')?.value.trim()||'Förfrågan om fönsterputs enligt bokningsformuläret',consentAccepted:true,capacity:{groups:groups(),address:byId('location').value.trim(),scope:getScope(),practical:{access:getAccess()},pricingCounts:getCounts()}})});
 const data=await response.json();if(!response.ok)throw Error(data.error||'Förfrågan kunde inte sparas.');
 $('[data-availability-message]').textContent='Din förfrågan är mottagen. Vi återkommer till dig. Ingen tid har reserverats.';button.hidden=true;
 }catch(error){$('[data-availability-message]').textContent=error.message;}finally{button.disabled=false;}
 };
 const relevant=new Set(['windowCount','muntinsCount','serviceScope','housingType','apartmentWindowOpening','windowOpening','windowHeight','access','location','postalCode','transportType']);
 for(const type of ['change','input'])form.addEventListener(type,event=>{if(relevant.has(event.target.id)||relevant.has(event.target.name))invalidate();});
 form.addEventListener('click',event=>{if(event.target.closest('#windowCountDecrease,#windowCountIncrease,#muntinsCountDecrease,#muntinsCountIncrease'))invalidate();});
 return {
 async load(){
 try{const data=await request('capacity_status',{});enabled=Boolean(data.enabled)&&getInvitation()?.invitationType!=='reserved_date';bookingOpen=Boolean(data.bookingOpen)&&enabled;
 if(enabled&&!initialized){initialized=true;root.hidden=false;
 const routingPrivacy=byId('routingPrivacy');if(routingPrivacy)routingPrivacy.hidden=false;
 const target=byId('windowCountGroup');
 if(target){
 const cards=(id,legend,options,help='')=>{const fieldset=document.createElement('fieldset');fieldset.className='choice-group';fieldset.id=id+'Group';fieldset.innerHTML=`<legend>${legend}</legend><input type="hidden" id="${id}" value="unknown"><div class="choice-grid ${options.length===3?'choice-grid-three':'choice-grid-two'}">${options.map(([value,title,detail])=>`<label class="choice-card"><input type="radio" name="${id}Choice" value="${value}"><span><strong>${title}</strong><small>${detail}</small></span></label>`).join('')}</div>${help?`<p class="field-help">${help}</p>`:''}`;fieldset.addEventListener('change',event=>{if(event.target.type!=='radio')return;byId(id).value=event.target.value;byId(id).dispatchEvent(new Event('change',{bubbles:true}));});return fieldset;};
 const opening=cards('windowOpening','Hur öppnas fönstren?',[
 ['inward','Inåt','Öppnas in mot rummet'],['outward','Utåt','Öppnas ut från huset'],['fixed','Fasta','Går inte att öppna'],['reversible','Vändbara','Kan vridas eller vändas'],['unknown','Vet inte eller olika','Beskriv gärna i kommentaren']]);
 const height=cards('windowHeight','Hur högt sitter fönstren?',[
 ['below',`Upp till ${String(data.heightLimit).replace('.',',')} meter`,'Fönstrets överkant'],['above',`Över ${String(data.heightLimit).replace('.',',')} meter`,'Fönstrets överkant'],['unknown','Vet inte eller olika','Vi hjälper dig att bedöma']
 ],'Mät från ytan där vi arbetar till fönstrets överkant.');
 target.before(opening,height);
 const syncOpening=()=>{opening.hidden=form.querySelector('[name="housingType"]:checked')?.value==='Lägenhet';};form.addEventListener('change',syncOpening);syncOpening();
 }

 }
 }catch{/* An older deployment keeps its original booking flow. */}return enabled;
 },refresh,range(date){if(date<today())date=today();if(date!==from){from=date;return refresh();}},get enabled(){return enabled;},get bookingOpen(){return bookingOpen;},get valid(){return !enabled||(ready&&searchKey===inputKey());},
 times(date){if(!ready||searchKey!==inputKey())return [];if(mode==='block')return (result?.slots||[]).filter(s=>s.date===date).map(s=>s.time);if(mode==='day')return result?.days?.includes(date)?[minutesTime(result.start)]:[];return result?.pairs?.some(p=>p.date===date&&p.secondDate===secondDate)?[minutesTime(result.start)]:[];},
 payload(){if(!enabled)return {};if(!this.valid)throw Error('Lediga tider behöver kontrolleras igen.');return {windowGroups:groups(),capacityMode:mode,capacitySecondDate:secondDate||null};}
 };
 function minutesTime(n){return `${String(Math.floor(n/60)).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`;}
 };
})();

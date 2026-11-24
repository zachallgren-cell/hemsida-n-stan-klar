// Shared accessible group editor; no legacy window count is silently converted to frames.
(() => {
 const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
 const scopes=['Endast utvändig','Invändig + utvändig','Fyrsidiga fönster'];
 const choices={opening:{unknown:'Okänt',inward:'Inåtgående',outward:'Utåtgående',fixed:'Fast',reversible:'Vändbart'},muntins:{unknown:'Okänt',no:'Nej',yes:'Ja'},height:{unknown:'Okänt',below:'Upp till gränsen',above:'Över gränsen'},access:{unknown:'Okänd åtkomst',accessible:'Åtkomligt',customer_home:'Kunden öppnar',contact_required:'Kontakt behövs',unusual:'Avvikande åtkomst'}};
 window.bergaCapacityGroups=(root,initial=[],defaults=()=>({}))=>{
 const renumber=()=>root.querySelectorAll('[data-frame-group]').forEach((f,i)=>{f.querySelector('legend').textContent=`Fönstergrupp ${i+1}`;});
 const read=()=>[...root.querySelectorAll('[data-frame-group]')].map(f=>Object.fromEntries([...f.querySelectorAll('[data-key]')].map(el=>[el.dataset.key,el.dataset.key==='count'?Number(el.value):el.value])));
 function add(g={}){
 g={count:1,scope:'Invändig + utvändig',opening:'unknown',muntins:'unknown',height:'unknown',access:'unknown',...defaults(),...g};
 const f=document.createElement('fieldset');f.dataset.frameGroup='';
 f.innerHTML=`<legend>Båggrupp</legend><label>Antal bågar<input data-key="count" type="number" min="1" max="250" step="1" value="${esc(g.count)}" required></label><label>Sidor<select data-key="scope">${scopes.map(v=>`<option ${v===g.scope?'selected':''}>${v}</option>`).join('')}</select></label>${Object.entries(choices).map(([k,opts])=>`<label>${({opening:'Öppningssätt',muntins:'Spröjs',height:'Överkantens höjd från arbetsytan',access:'Åtkomst'})[k]}<select data-key="${k}">${Object.entries(opts).map(([v,l])=>`<option value="${v}" ${g[k]===v?'selected':''}>${l}</option>`).join('')}</select></label>`).join('')}<button type="button" data-remove-group>Ta bort grupp</button>`;
 f.querySelector('[data-remove-group]').onclick=()=>{f.remove();renumber();root.dispatchEvent(new Event('change',{bubbles:true}));};root.insertBefore(f,button);renumber();
 }
 const button=document.createElement('button');button.type='button';button.textContent='Lägg till båggrupp';button.onclick=()=>add();root.append(button);
 const set=groups=>{root.querySelectorAll('[data-frame-group]').forEach(f=>f.remove());groups.forEach(add);};set(initial.length?initial:[{}]);
 return {read,set,add};
 };
 window.bergaCapacityGroups.labels=choices;
})();

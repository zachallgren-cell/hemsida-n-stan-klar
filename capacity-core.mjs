export const scopes=['Endast utvändig','Invändig + utvändig','Fyrsidiga fönster'];
export const choices={opening:{unknown:'Okänt',inward:'Inåtgående',outward:'Utåtgående',fixed:'Fast',reversible:'Vändbart'},muntins:{unknown:'Okänt',no:'Nej',yes:'Ja'},height:{unknown:'Okänt',below:'Upp till höjdgränsen',above:'Över höjdgränsen'},access:{unknown:'Okänd åtkomst',accessible:'Åtkomligt',customer_home:'Kunden öppnar',contact_required:'Kontakt behövs',unusual:'Avvikande åtkomst'}};
export const groupKey=g=>[g.scope,g.opening,g.muntins,g.height].join('|');
export const escapeHtml=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export const sameGroups=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export function observations(bookings,records,config){
 const samples=new Map();
 const jobs=bookings.map(b=>{
 const r=records.find(r=>r.booking_id===String(b.id)),e=b.capacity_estimate;
 const comparable=Boolean(e && r?.actual_minutes>0 && r.actual_staff===e.staff && sameGroups(r.performed_groups,b.window_groups) && !r.excluded && !r.deviations?.trim());
 const job={booking:b,record:r,estimate:e,comparable};
 // Only homogeneous jobs with explicitly unchanged scope/access support a combination value.
 if(comparable && b.window_groups?.length===1){
 const g=b.window_groups[0];
 if(!['opening','muntins','height','access'].some(k=>g[k]==='unknown') && ['accessible','customer_home'].includes(g.access)){
 const value=(Number(r.actual_minutes)-Number(e.baseMinutes))*Number(r.actual_staff)/Number(g.count);
 if(value>0){const key=groupKey(g)+'@'+g.access+'@'+e.staff;if(!samples.has(key))samples.set(key,[]);samples.get(key).push({value,job});}
 }}
 return job;
 });
 const suggestions=[...samples].map(([key,rows])=>{
 const values=rows.map(r=>r.value).sort((a,b)=>a-b),n=values.length;
 const median=n%2?values[(n-1)/2]:(values[n/2-1]+values[n/2])/2;
 const proposed=n>=5 && values.at(-1)/values[0]<=2?Math.round(median*10)/10:null;
 const [combination,access,staff]=key.split('@');const current=config.combinations?.[combination]??null;
 return {key:combination,access,staff:Number(staff),count:n,current,proposed,rows:rows.map(r=>({estimated:r.job.estimate.rawMinutes,actual:r.job.record.actual_minutes})),fits:proposed===null?null:rows.filter(({job})=>Number(job.record.actual_minutes)<=Math.ceil((Number(config.baseMinutes)+job.booking.window_groups[0].count*proposed/job.estimate.staff)/30)*30).length};
 });
 return {jobs,suggestions};
}

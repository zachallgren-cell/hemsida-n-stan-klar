import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {inquiryDatabase,adminId,martinId} from './helpers/inquiry-db.mjs';
const tick=()=>new Promise(r=>setTimeout(r,20));
const source=await readFile(new URL('../admin-inquiries.js',import.meta.url),'utf8');
test('ADM-03 DOM and database: create, link customer, failure retention, transfer to Martin, own/overdue filters, close, logout',async()=>{
 const c=await inquiryDatabase();const dom=new JSDOM('<button data-admin-view="inquiries"></button><section id="root"></section>',{url:'https://example.invalid/admin.html',runScripts:'outside-only'}),w=dom.window;let user=adminId,fail=false,queue=Promise.resolve();
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};w.confirm=()=>true;
 const enqueue=fn=>{const next=queue.then(async()=>{try{return {data:await fn()};}catch(e){return {error:{message:e.message}};}});queue=next;return next;};
 const client={auth:{getUser:async()=>({data:{user:{id:user}}})},rpc(name,args={}){return enqueue(()=>{if(fail&&name==='inquiry_save')throw new Error('TEST sparfel');return c.as(user,()=>c.rpc(name,Object.values(args)));});},from(table){let fields='*',filter=null,sort=null;const q={select(f){fields=f;return q;},eq(key,value){filter=[key,value];return q;},order(key,{ascending=true}={}){sort=[key,ascending];return q;},then(resolve,reject){return enqueue(()=>c.as(user,async()=>{const sql=`select ${fields} from ${table}${filter?` where ${filter[0]}=$1`:''}${sort?` order by ${sort[0]} ${sort[1]?'asc':'desc'}`:''}`;return JSON.parse(JSON.stringify((await c.db.query(sql,filter?[filter[1]]:[])).rows));})).then(resolve,reject);}};return q;}};
 let controller,redirect;
 async function settle(){await queue;await tick();await queue;await tick();}
 const root=w.document.getElementById('root'),$=s=>root.querySelector(s);
 async function click(selector){$(selector).click();await settle();}
 function change(name,value){$('form').elements.namedItem(name).value=value;$('form').dispatchEvent(new w.Event('input',{bubbles:true}));}
 async function submit(){$('form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await settle();}
 try{
  w.eval(source.replace(/export /g,'')+'\nwindow.initInquiries=initInquiries;');controller=w.initInquiries({supabase:client,root,openBooking(){},navigate:url=>{redirect=url;}});controller.setAuthorized(true);await settle();controller.load('inquiries');await settle();
  await click('[data-new]');change('customer_id',(await c.db.query('select id from customers')).rows[0].id);$('form').elements.customer_id.dispatchEvent(new w.Event('change',{bubbles:true}));assert.equal($('form').elements.name.value,'TEST Kundkort');
  change('request','TEST <script> fönsterputs');change('follow_up_date','2020-01-01');change('notes','TEST telefonanteckning');await submit();assert.match($('[data-detail-message]').textContent,/sparad/);assert.equal((await c.db.query('select * from inquiries')).rows.length,1);assert.equal($('[data-list] script'),null);
  await click('[data-create-booking]');assert.match(redirect,/bokning.html\?inquiry=/);const intent=JSON.parse(w.sessionStorage.getItem('bergaInquiryBooking'));assert.ok(intent.token);assert.equal(intent.inquiry.name,'TEST Kundkort');assert.equal((await c.db.query('select status from inquiries')).rows[0].status,'Ny');
  fail=true;change('next_step','TEST Ring i morgon');await submit();assert.equal($('form').elements.next_step.value,'TEST Ring i morgon');assert.match($('[data-detail-message]').textContent,/TEST sparfel/);
  fail=false;change('responsible','Martin');change('status','Pågår');await submit();await click('[data-close]');user=martinId;await click('[data-refresh]');assert.match($('[data-notices]').textContent,/Dags att följa upp/);assert.match($('[data-notices]').textContent,/Du har fått ansvar/);
  $('[data-filter]').value='mine';$('[data-filter]').dispatchEvent(new w.Event('change'));assert.match($('[data-list]').textContent,/TEST Kundkort/);
  $('[data-filter]').value='overdue';$('[data-filter]').dispatchEvent(new w.Event('change'));assert.match($('[data-list]').textContent,/Förfallen/);
  await click('[data-open]');assert.equal($('form').elements.notes.value,'TEST telefonanteckning');assert.match($('[data-history]').textContent,/telefonanteckning/);change('status','Avslutad');await submit();await click('[data-close]');assert.doesNotMatch($('[data-notices]').textContent,/Dags att följa upp/);assert.match($('[data-list]').textContent,/Inga förfrågningar/);
  controller.setAuthorized(false);assert.equal($('[data-list]').textContent,'');assert.equal($('dialog').open,false);
 }finally{controller?.setAuthorized(false);dom.window.close();await c.db.close();}
});
test('ADM-03 actual booking page: inquiry prefills contacts and opens regular calendar; missing inquiry session fails closed; direct booking retains seasonal flow',async()=>{
 const html=await readFile(new URL('../bokning.html',import.meta.url),'utf8'),script=await readFile(new URL('../booking.js',import.meta.url),'utf8');
 for(const mode of ['inquiry','missing','public']){
  const id=crypto.randomUUID(),dom=new JSDOM(html,{url:`https://example.invalid/bokning.html${mode==='public'?'':`?inquiry=${id}`}`,runScripts:'outside-only'}),w=dom.window;
  try{
   w.matchMedia=()=>({matches:false});w.HTMLElement.prototype.scrollIntoView=()=>{};w.fetch=async()=>({ok:true,json:async()=>({bookings:[],blockedDates:[],capacityOverrides:[]})});
   w.bergaWorkOrder={};
   if(mode==='inquiry')w.sessionStorage.setItem('bergaInquiryBooking',JSON.stringify({token:crypto.randomUUID(),inquiry:{id,name:'TEST Namn',email:'test@example.invalid',phone:'0700000000'}}));
   w.eval(script);await tick();
   if(mode==='inquiry'){assert.equal(w.document.getElementById('regularBookingExperience').hidden,false);assert.equal(w.document.getElementById('name').value,'TEST Namn');assert.equal(w.document.getElementById('email').value,'test@example.invalid');assert.equal(w.document.getElementById('phone').value,'0700000000');assert.ok(w.document.querySelector('#calendarGrid button:not(:disabled)'));}
   if(mode==='missing'){assert.equal(w.document.getElementById('regularBookingExperience').hidden,true);assert.match(w.document.body.textContent,/Förfrågan kunde inte öppnas/);}
   if(mode==='public'){assert.equal(w.document.getElementById('regularBookingExperience').hidden,true);assert.equal(w.document.getElementById('paxExperience').hidden,false);}
  }finally{dom.window.close();}
 }
});

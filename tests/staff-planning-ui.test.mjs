import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {planningDatabase,adminId,staffId} from './helpers/planning-db.mjs';
const source=await readFile(new URL('../staff-planning.js',import.meta.url),'utf8');
const keys={staff_planning:[],staff_save_unavailability:['p_day','p_all_day','p_start','p_end'],staff_delete_unavailability:['p_id'],staff_confirm_assignment:['p_assignment_id','p_version'],admin_assign_staff_job:['p_job_id','p_staff_user_id'],admin_update_staff_schedule:['p_job_id','p_version','p_day','p_start','p_minutes'],admin_release_staff_job:['p_job_id','p_staff_user_id','p_reason']};
const tick=()=>new Promise(r=>setTimeout(r,10));
async function saved(element){for(let i=0;i<300;i++){const message=element.querySelector('[data-plan-message]').textContent;if(message==='Sparat.')return;if(message!=='Sparar…')throw Error(message);await tick();}throw Error('Timed out saving');}
function view(context,id,planner=false){
 const dom=new JSDOM('<main id="calendar"></main>',{runScripts:'outside-only',url:'https://test.invalid'});dom.window.eval(source);dom.window.confirm=()=>true;
 const element=dom.window.document.querySelector('main');let fail=false;
 const client={rpc:async(name,args={})=>{if(fail)return {error:{message:'TEST nätverksfel'}};try{return {data:await context.as(id,planner?'aal2':'aal1',()=>context.rpc(name,keys[name].map(k=>args[k]??null)))};}catch(error){return {error};}}};
 const controller=dom.window.bergaStaffPlanning.mount({element,client,planner});
 const submit=form=>form.dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true}));
 return {dom,element,controller,submit,setFail(v){fail=v;},close(){controller.clear();dom.window.close();}};
}
test('ADM-07 actual DOM + PostgreSQL with worker and planner: whole/partial blocks, assignment, confirm, revised time, conflict and reminders',async()=>{
 const c=await planningDatabase();const staff=view(c,staffId),admin=view(c,adminId,true);
 try{
 const id=await c.job(2,'10:00',120);await staff.controller.refresh();await admin.controller.refresh();
 assert.equal(staff.element.querySelectorAll('[data-plan-day]').length,7);assert.match(staff.element.textContent,/Inga hinder registrerade/);assert.match(admin.element.textContent,/Saknar bekräftad bemanning inom två veckor/);
 assert.equal(staff.element.querySelector('[data-plan-time]'),null);assert.equal(admin.element.querySelector('[data-plan-block]'),null);
 const day=c.day(2);let form=staff.element.querySelector(`[data-plan-day="${day}"] [data-plan-block]`);
 staff.submit(form);await saved(staff.element);await admin.controller.refresh();
 assert.match(admin.element.querySelector(`[data-plan-day="${day}"]`).textContent,/Kan inte jobba: Hela dagen/);
 assert.equal(admin.element.querySelector(`[data-plan-job="${id}"] option[value="${staffId}"]`),null);
 staff.element.querySelector('[data-plan-delete]').click();await saved(staff.element);
 form=staff.element.querySelector(`[data-plan-day="${day}"] [data-plan-block]`);form.elements.allDay.checked=false;form.elements.allDay.dispatchEvent(new staff.dom.window.Event('change',{bubbles:true}));assert.equal(form.elements.start.disabled,false);form.elements.start.value='11:00';form.elements.end.value='12:00';staff.submit(form);await saved(staff.element);
 assert.match(staff.element.textContent,/Kan inte jobba: 11:00–12:00/);staff.element.querySelector('[data-plan-delete]').click();await saved(staff.element);
 await admin.controller.refresh();form=admin.element.querySelector(`[data-plan-job="${id}"] [data-plan-assign]`);form.elements.staff.value=staffId;admin.submit(form);await saved(admin.element);
 await staff.controller.refresh();assert.match(staff.element.textContent,/Du har tilldelats ett pass/);assert.match(staff.element.textContent,/Tilldelat – väntar på bekräftelse/);
 staff.element.querySelector('[data-plan-confirm]').click();await saved(staff.element);assert.match(staff.element.textContent,/Bekräftat/);assert.equal(staff.element.querySelector('[data-plan-confirm]'),null);
 await admin.controller.refresh();assert.doesNotMatch(admin.element.textContent,/Saknar bekräftad bemanning inom två veckor/);
 form=admin.element.querySelector('[data-plan-time]');form.elements.start.value='13:00';admin.submit(form);await saved(admin.element);
 await staff.controller.refresh();assert.match(staff.element.textContent,/Passet har en ny tid/);assert.equal(staff.element.querySelector('[data-plan-confirm]').dataset.version,'2');assert.match(staff.element.textContent,/13:00–15:00/);
 // Retry of a scheduled run produces one reminder and one planner escalation per schedule version.
 await c.db.exec("update staff_job_assignments set confirmation_requested_at=now()-interval '49 hours' where status='assigned';select private.staff_refresh_reminders();select private.staff_refresh_reminders();");
 await staff.controller.refresh();await admin.controller.refresh();assert.match(staff.element.textContent,/Påminnelse: bekräfta passet/);assert.match(admin.element.textContent,/48 timmar utan kvittens/);
 form=staff.element.querySelector(`[data-plan-day="${day}"] [data-plan-block]`);staff.submit(form);await saved(staff.element);await admin.controller.refresh();assert.match(admin.element.textContent,/Konflikt med blockering/);assert.match(admin.element.textContent,/TEST Personal: Tilldelat/);
 staff.element.querySelector('[data-plan-confirm]').click();await saved(staff.element);await admin.controller.refresh();assert.match(admin.element.textContent,/TEST Personal: Bekräftat/);assert.doesNotMatch(admin.element.textContent,/48 timmar utan kvittens/);
 // Week navigation covers exactly 56 rolling dates, using server date rather than host timezone.
 for(let i=0;i<7;i++)staff.element.querySelector('[data-plan-week="1"]').click();assert.equal(staff.element.querySelector('[data-plan-week="1"]').disabled,true);assert.equal(staff.element.querySelectorAll('[data-plan-day]')[6].dataset.planDay,c.day(55));
 staff.element.querySelector('[data-plan-week="-1"]').click();assert.equal(staff.element.querySelectorAll('[data-plan-day]')[0].dataset.planDay,c.day(42));
 // Network failure retains the entered interval and reports a recoverable error.
 form=staff.element.querySelector('[data-plan-block]');form.elements.allDay.checked=false;form.elements.allDay.dispatchEvent(new staff.dom.window.Event('change',{bubbles:true}));form.elements.start.value='08:30';staff.setFail(true);staff.submit(form);for(let i=0;i<100&&staff.element.querySelector('[data-plan-message]').textContent==='Sparar…';i++)await tick();assert.match(staff.element.textContent,/TEST nätverksfel/);assert.equal(form.elements.start.value,'08:30');
 }finally{staff.close();admin.close();await c.db.close();}
});
test('ADM-07 stale responses cannot restore data after signout; failed planner gate hides controls',async()=>{
 const dom=new JSDOM('<main></main>',{runScripts:'outside-only'});dom.window.eval(source);let resolve;const element=dom.window.document.querySelector('main');
 const controller=dom.window.bergaStaffPlanning.mount({element,client:{rpc:()=>new Promise(r=>{resolve=r;})}});const loading=controller.refresh();controller.clear();resolve({data:{}});await loading;assert.equal(element.textContent,'');
 const rejected=dom.window.bergaStaffPlanning.mount({element,planner:true,client:{rpc:async()=>({data:{planner:false}})}});await rejected.refresh();assert.match(element.textContent,/Planerarbehörighet krävs/);assert.equal(element.querySelector('[data-plan-time]'),null);rejected.clear();dom.window.close();
});

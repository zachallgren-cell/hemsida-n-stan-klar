// Isolated ADM-02 preview: synthetic data, local PostgreSQL, no email or production access.
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {planningDatabase,adminId,staffId,otherId} from './helpers/planning-db.mjs';
const context=await planningDatabase();
await context.insert();
await context.insert(2);
await context.db.query("update bookings set booking_date=$1 where id in (1,2)",[context.day(2)]);
await context.db.exec("update bookings set booking_time='15:00',customer_name='TEST · Ny bokning',address='Nästa testväg 5' where id=2");
await context.db.exec("insert into capacity_routes(origin,destination,minutes) values('testvägen 1','nästa testväg 5',20)");
await context.admin(()=>context.rpc('work_order_set_time_rule',['En våning','Invändig + utvändig',10,20,20]));
const admin=fn=>context.as(adminId,'aal2',fn);
await admin(()=>context.rpc('work_order_review_settings',[adminId,true]));
let order=await admin(()=>context.rpc('work_order_get',['1']));
await admin(()=>context.rpc('work_order_save',['1',order.order.revision,{planned_people:2,manual_minutes:240,travel_minutes:30,packing_minutes:15,method:'Vattenmatad stång utvändigt, handputs invändigt.',equipment:'Skydd för golv och möbler. Kontrollera stegens skick.',caution:'Kunden har uppgett en spricka i ett köksfönster. Kontrollera tillsammans före putsning.',planning_note:'Ring kunden före avfärd. Tillträdesdetaljer kompletteras per telefon.',practical_override:{outdoor_water:'yes'}},false]));
const job=await admin(()=>context.rpc('admin_create_staff_shift',['1',120,30,2]));await admin(()=>context.rpc('admin_assign_staff_job',[job,staffId]));
const photoId=crypto.randomUUID();await context.as(null,null,()=>context.rpc('work_order_record_photo',[photoId,'1','customer',null,'test-hash','image/jpeg',100]),'service_role');
const root=path.resolve(fileURLToPath(new URL('../',import.meta.url)));
const mockClient=String.raw`
(function(){
 const role=location.pathname==='/personal.html'?'staff':'admin';
 const send=async(body)=>{const r=await fetch('/test-api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,role})});return r.json()};
 const session={access_token:'LOCAL-TEST',user:{id:role==='admin'?'10000000-0000-4000-8000-000000000001':'10000000-0000-4000-8000-000000000002',email:role+'@example.invalid'}};
 const client={auth:{getSession:async()=>({data:{session}}),getUser:async()=>({data:{user:session.user}}),onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}}},mfa:{getAuthenticatorAssuranceLevel:async()=>({data:{currentLevel:'aal2',nextLevel:'aal2'}}),listFactors:async()=>({data:{totp:[],all:[]}})},signOut:async()=>({error:{message:'Lokal testvy – ingen riktig inloggning.'}})},
 rpc:(name,args={})=>send({name,args}),
 from(table){let filters=[],single=false,mutation=false;const q={select(){return q},eq(k,v){filters.push([k,v]);return q},neq(){return q},in(){return q},is(){return q},not(){return q},gte(){return q},lte(){return q},gt(){return q},lt(){return q},or(){return q},order(){return q},limit(){return q},range(){return q},single(){single=true;return q},maybeSingle(){single=true;return q},insert(){mutation=true;return q},update(){mutation=true;return q},upsert(){mutation=true;return q},delete(){mutation=true;return q},then(resolve,reject){if(mutation)return Promise.resolve({data:null,error:{message:'Den här ändringen är inte tillgänglig med testdata.'}}).then(resolve,reject);return send({table,filters,single}).then(resolve,reject)}};return q},
 channel(){return {on(){return this},subscribe(){return this},unsubscribe(){}}},removeChannel(){},storage:{from(){return {createSignedUrl:async()=>({error:{message:'Ingen produktionslagring i förhandsvisningen'}})}}}};
 window.supabase={createClient:()=>client};
})();`;
const port=Number(process.argv[2] || 8770);
async function systemPage(name){
 let page=await readFile(path.join(root,name),'utf8');
 page=page.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/,'');
 page=page.replace(/<script src="vendor\/supabase[^>]*><\/script>/,'<script src="/preview-client.js"></script>');
 page=page.replace("const SUPABASE_URL = 'https://xeyippgcoqfskcmqzazx.supabase.co';","const SUPABASE_URL = window.location.origin;");
 page=page.replace('<body','<body');
 page=page.replace(/(<body[^>]*>)/,'$1<div role="note" style="position:relative;z-index:100;padding:8px 16px;background:#fff3ce;color:#624800;font:13px system-ui;text-align:center">LOKAL FÖRHANDSVISNING · Befintliga systemets sidor med TEST-data · <a href="/admin.html">Admin</a> · <a href="/personal.html">Personal</a> · Ingen produktionskoppling</div>');
 return page;
}
const rpcArgs={staff_planning:[],admin_staff_shift_proposal:['p_booking_id','p_people'],admin_create_staff_shift:['p_booking_id','p_onsite','p_travel','p_people','p_template'],admin_update_staff_shift:['p_job_id','p_version','p_day','p_arrival','p_onsite','p_travel'],admin_update_staff_schedule:['p_job_id','p_version','p_day','p_start','p_minutes'],staff_confirm_assignment:['p_assignment_id','p_version'],staff_save_unavailability:['p_day','p_all_day','p_start','p_end'],staff_delete_unavailability:['p_id'],staff_claim_job:['p_job_id'],staff_release_job:['p_job_id'],staff_start_job_time:['p_job_id'],staff_stop_job_time:['p_job_id','p_action'],staff_set_checklist_item:['p_item_id','p_completed','p_note'],staff_get_me:[],staff_list_jobs:[],staff_get_job:['p_job_id'],work_order_get_for_job:['p_job_id'],work_order_get:['p_booking_id'],work_order_save:['p_booking_id','p_revision','p_data','p_review'],work_order_review_queue:[],work_order_review_settings:['p_reviewer','p_save'],work_order_set_time_rule:['p_housing','p_scope','p_regular','p_muntins','p_fixed'],admin_assign_staff_job:['p_job_id','p_staff_user_id'],admin_release_staff_job:['p_job_id','p_staff_user_id']};
// Serialize transaction-scoped test roles on one in-memory database connection.
let sequence=Promise.resolve();
const server=http.createServer(async(req,res)=>{
 try{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; frame-src 'none'; form-action 'none'");
  const pathname=new URL(req.url,'http://localhost').pathname;
  if(pathname==='/'){res.writeHead(302,{Location:'/admin.html'});return res.end();}
  if(['/admin.html','/personal.html','/bokning.html'].includes(pathname)){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(await systemPage(pathname.slice(1)));}
  if(pathname==='/booking.js'){
   const source=await readFile(path.join(root,'booking.js'),'utf8');
   res.setHeader('Content-Type','text/javascript');
   return res.end(source.replace("'https://xeyippgcoqfskcmqzazx.functions.supabase.co'","window.location.origin + '/functions/v1'"));
  }
  if(pathname==='/functions/v1/booking-invitation'){
   res.setHeader('Content-Type','application/json');
   return res.end(JSON.stringify({active:true,date:'2027-04-10',invitationType:'reserved_date',email:'test@example.invalid',expiresAt:'2027-04-11T00:00:00Z'}));
  }
  if(pathname==='/functions/v1/booked-slots'){
   res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({bookings:[],blockedDates:[],capacityOverrides:[]}));
  }
  if(pathname.startsWith('/functions/v1/') && !pathname.endsWith('/work-order-photos')){
   res.writeHead(400,{'Content-Type':'application/json'});return res.end(JSON.stringify({error:'Lokal förhandsvisning: ingen riktig bokning eller betalning skickas.'}));
  }
  if(pathname==='/preview-client.js'){res.setHeader('Content-Type','text/javascript');return res.end(mockClient);}

  if(pathname==='/photos' || pathname==='/functions/v1/work-order-photos'){let text='';for await(const c of req)text+=c;const body=JSON.parse(text);res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(body.action==='sign'?{url:'/work-detail.jpg'}:{error:'Testa uppladdning i de automatiska testerna. Denna förhandsvisning sparar inga filer.'}));}
  if(req.url==='/test-api'){
   let text='';for await(const c of req)text+=c;const body=JSON.parse(text);
   const result=sequence.then(async()=>{
    const id={admin:adminId,staff:staffId,other:otherId}[body.role] || otherId;
    if(body.name==='staff_list_jobs')return {data:await context.as(id,'aal1',async()=> (await context.db.query('select * from public.staff_list_jobs()')).rows)};
    if(body.name){const keys=rpcArgs[body.name];if(!keys)return {data:null,error:{message:'Den här funktionen körs inte med testdata.'}};return {data:await context.as(id,body.role==='admin'?'aal2':'aal1',()=>context.rpc(body.name,keys.map(k=>body.args[k]??(k==='p_save'?false:null))))};}
    const readable=['bookings','customers','follow_up_tasks','staff_profiles','work_order_time_rules','staff_jobs','staff_job_assignments','checklist_templates','checklist_template_items','staff_time_entries','staff_job_commissions','staff_job_costs','staff_job_events'];
    if(body.role!=='admin')throw new Error('TEST åtkomst nekad');
    if(!readable.includes(body.table))return {data:body.single?null:[],error:null};
    const rows=(await context.db.query('select * from '+body.table)).rows.filter(r=>(body.filters || []).every(([k,v])=>String(r[k])===String(v))).map(row=>{
     if(body.table!=='bookings')return row;
     return {...row,booking_date:row.booking_date.toISOString().slice(0,10),created_at:'2026-10-26T09:00:00Z',email_confirmed_at:'2026-10-26T09:01:00Z',payment_status:'unpaid',price_before_rut:row.price,material_cost:150,labor_cost_before_rut:Number(row.price || 0)-150,transport_cost:0,rut_deduction:0,rut_choice:'Nej, jag vill inte använda RUT-avdrag'};
    });return {data:body.single?rows[0] || null:rows,error:null};
   });sequence=result.catch(()=>{});res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(await result.catch(e=>({error:{message:e.message}}))));
  }
  const filename=path.resolve(root,'.'+req.url.split('?')[0]);if(!filename.startsWith(root+path.sep))throw new Error('Not found');
  if(!['.css','.js','.mjs','.jpg','.jpeg','.png','.svg','.webmanifest'].includes(path.extname(filename)))throw new Error('Not found');
  res.setHeader('Content-Type',({'.css':'text/css','.js':'text/javascript','.jpg':'image/jpeg','.jpeg':'image/jpeg','.mjs':'text/javascript','.png':'image/png','.svg':'image/svg+xml','.webmanifest':'application/manifest+json'})[path.extname(filename)]);res.end(await readFile(filename));
 }catch{res.statusCode=404;res.end('Not found');}
});server.listen(port,'127.0.0.1',()=>console.log('Lokal förhandsvisning: http://127.0.0.1:'+port+'/admin.html'));

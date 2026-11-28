// Isolated ADM-07 preview with synthetic identities, real PostgreSQL RPCs and no production access.
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {planningDatabase,adminId,staffId} from './helpers/planning-db.mjs';
const context=await planningDatabase();
async function seedPass(bookingId, dayOffset, time, minutes, people = 1) {
 await context.insert(bookingId);
 await context.db.query('update bookings set booking_date=$1, booking_time=$2 where id=$3',[context.day(dayOffset),time,bookingId]);
 const travel = bookingId === 4 ? 25 : 0;
 return context.admin(()=>context.rpc('admin_create_staff_shift',[String(bookingId),minutes,travel,people]));
}
const confirmed=await seedPass(1,1,'08:00',120);
await context.admin(()=>context.rpc('admin_assign_staff_job',[confirmed,staffId]));
const assignment=(await context.db.query('select id,schedule_version from staff_job_assignments where job_id=$1',[confirmed])).rows[0];
await context.staff(()=>context.rpc('staff_confirm_assignment',[assignment.id,assignment.schedule_version]));
await seedPass(4,5,'14:00',120);
const one=await seedPass(2,2,'09:00',180,2),two=await seedPass(3,4,'10:00',120);
await context.admin(()=>context.rpc('admin_assign_staff_job',[one,staffId]));
await context.admin(()=>context.rpc('admin_assign_staff_job',[two,staffId]));
await context.staff(()=>context.rpc('staff_save_unavailability',[context.day(4),false,'11:00','13:00']));
await context.db.exec("update staff_job_assignments set confirmation_requested_at=now()-interval '49 hours' where status='assigned'");
await context.insert(5);
await context.db.query("update bookings set booking_date=$1,booking_time='16:30',address='Nästa testväg 5',customer_name='TEST · Ny bokning' where id=5",[context.day(5)]);
await context.admin(()=>context.rpc('work_order_set_time_rule',['En våning','Invändig + utvändig',10,20,20]));
await context.db.exec("insert into capacity_routes(origin,destination,minutes) values('testvägen 1','nästa testväg 5',20)");
const args={admin_staff_shift_proposal:['p_booking_id','p_people'],admin_create_staff_shift:['p_booking_id','p_onsite','p_travel','p_people','p_template'],staff_get_me:[],staff_list_jobs:[],staff_get_job:['p_job_id'],staff_claim_job:['p_job_id'],staff_release_job:['p_job_id'],work_order_get_for_job:['p_job_id'],staff_planning:[],staff_save_unavailability:['p_day','p_all_day','p_start','p_end'],staff_delete_unavailability:['p_id'],staff_confirm_assignment:['p_assignment_id','p_version'],admin_update_staff_shift:['p_job_id','p_version','p_day','p_arrival','p_onsite','p_travel'],admin_update_staff_schedule:['p_job_id','p_version','p_day','p_start','p_minutes'],admin_assign_staff_job:['p_job_id','p_staff_user_id'],admin_release_staff_job:['p_job_id','p_staff_user_id','p_reason']};
const html=`<!doctype html><html lang="sv"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>ADM-07 lokal test</title><link rel="stylesheet" href="/staff-planning.css"><link rel="stylesheet" href="/admin-workforce.css"><style>body{font:16px system-ui;background:#edf5f9;margin:0;color:#122f42}main{max-width:1100px;margin:auto;padding:20px}header{display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap}header select{font:inherit;padding:.75rem}h1{font-size:1.5rem}small{color:#814316}</style></head><body><main><small>LOKAL TEST · Syntetiska uppgifter</small><header><h1>Berga Fönsterputs · Bemanning</h1><a href="/personal.html">Öppna personalvyn</a></header><h2>Bokningar utan personalpass</h2><p id="workforceAdminMessage" role="status"></p><div class="workforce-list" id="unplannedBookingsList"></div><div id="adminStaffPlanning"></div></main><script src="/staff-planning.js"></script><script src="/admin-workforce.js"></script><script>

const request=async payload=>{
 const response=await fetch('/test-api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...payload,role:'admin'})});
 return response.json();
};
const client={
 rpc:(name,args={})=>request({name,args}),
 from(table){
  const query={select:()=>query,order:()=>query,limit:()=>query,then:(resolve,reject)=>request({table}).then(resolve,reject)};
  return query;
 }
};
const controller=window.bergaAdminWorkforce.init({supabase:client});
controller.setAuthorized(true);
request({table:'bookings'}).then(({data})=>{controller.setBookings(data);return controller.load('workforce');});
</script></body></html>`;
const personal=(await readFile(new URL('../personal.html',import.meta.url),'utf8'))
 .replace(/<meta http-equiv="Content-Security-Policy"[^>]+>/,'')
 .replace(/<script src="vendor\/supabase[^>]+><\/script>/,'<script src="/preview-client.js"></script>')
 .replace('<main>','<main><p><small>LOKAL TEST · Syntetiska uppgifter</small> · <a href="/">Visa som Martin</a></p>');
const previewClient=`window.supabase={createClient:()=>({
 auth:{getSession:async()=>({data:{session:{access_token:'TEST'}}}), signOut:async()=>{location.reload();}},
 rpc:async(name,args={})=>{
  const response=await fetch('/test-api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,args,role:'staff'})});
  return response.json();
 }
})};`;
const previewTables=new Set(['bookings','staff_profiles','staff_jobs','staff_job_assignments','checklist_templates','checklist_template_items','staff_time_entries','staff_job_commissions','staff_job_costs','staff_job_events']);
let sequence=Promise.resolve();
const server=http.createServer(async(req,res)=>{
 try{
  if(req.url==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(html);}
  if(req.url==='/personal.html'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(personal);}
  if(req.url==='/preview-client.js'){res.setHeader('Content-Type','text/javascript');return res.end(previewClient);}
  if(req.url==='/test-api'&&req.method==='POST'){
   let input='';for await(const part of req)input+=part;const body=JSON.parse(input);
   const operation=sequence.then(async()=>{
    if(body.table && body.role==='admin' && previewTables.has(body.table)){
     const query=body.table==='bookings'
      ? 'select *, booking_date::text as booking_date from public.bookings'
      : 'select * from public.'+body.table;
     return {data:(await context.db.query(query)).rows};
    }
    if(!Object.hasOwn(args,body.name))throw Error('Okänd testfunktion');
    const asRole=body.role==='admin'?context.admin:context.staff;
    const data=await asRole(async()=>{
     if(body.name==='staff_list_jobs')return (await context.db.query('select * from staff_list_jobs()')).rows;
     return context.rpc(body.name,args[body.name].map(key=>body.args[key]??null));
    });
    return {data};
   });
   sequence=operation.catch(()=>{});

   res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(await operation.catch(e=>({error:{message:e.message}}))));
  }
  const file=new URL(req.url,'http://127.0.0.1').pathname;
  const assets={
   '/admin-workforce.js':'text/javascript','/admin-workforce.css':'text/css','/staff-planning.js':'text/javascript','/personal.js':'text/javascript','/work-order.js':'text/javascript',
   '/staff-planning.css':'text/css','/personal.css':'text/css','/work-order.css':'text/css',
   '/logo-compact.png':'image/png','/favicon-48.png':'image/png','/site.webmanifest':'application/manifest+json'
  };
  if(!Object.hasOwn(assets,file))throw Error('Not found');
  res.setHeader('Content-Type',assets[file]);res.end(await readFile(new URL('..'+file,import.meta.url)));

 }catch{res.statusCode=404;res.end('Not found');}
});
const port = Number(process.argv[2] ?? 8777);
server.listen(port,'127.0.0.1',()=>console.log(`ADM-07 TEST: http://127.0.0.1:${server.address().port}`));

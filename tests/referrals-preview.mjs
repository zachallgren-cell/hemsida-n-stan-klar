import {buildReferralRewardEmail} from '../supabase/functions/_shared/referrals.ts';
// MKT-10 test environment. All writes stay in PGlite; all mail is captured.
import http from 'node:http';import{readFile}from'node:fs/promises';import path from'node:path';
import{referralDatabase}from'./helpers/referral-db.mjs';import{referralRuntime,serialize,hash,adminJwt}from'./helpers/referral-runtime.mjs';
const port=8774,root=path.resolve(new URL('..',import.meta.url).pathname),c=await referralDatabase(),runtime=await referralRuntime(c,{siteUrl:`http://127.0.0.1:${port}`});
// Optional synthetic snapshot lets a preview upgrade preserve existing links/data.
if(process.env.MKT10_PREVIEW_STATE){
 const snapshot=JSON.parse(await readFile(process.env.MKT10_PREVIEW_STATE,'utf8'));
 await c.db.exec("begin;set local session_replication_role=replica;delete from bookings;delete from referral_rewards;delete from customers");
 try{
  for(const [table,rows] of [['customers',snapshot.customers],['referral_rewards',snapshot.rewards],['bookings',snapshot.bookings]]){
   const columns=new Set((await c.db.query("select column_name from information_schema.columns where table_schema='public' and table_name=$1",[table])).rows.map(r=>r.column_name));
   for(const row of rows || []){const keys=Object.keys(row).filter(k=>columns.has(k));await c.db.query(`insert into ${table}(${keys.join(',')}) values(${keys.map((_,i)=>'$'+(i+1)).join(',')})`,keys.map(k=>row[k]));}
  }
  await c.db.exec('commit');runtime.messages.push(...snapshot.messages || []);
 }catch(error){await c.db.exec('rollback');throw error;}
}
const owner=await c.card('old@example.invalid');
await c.db.query("update bookings set customer_name='TEST Tipsare',management_token_hash=$1,management_token_expires_at='2027-07-01' where id=9",[await hash('b'.repeat(64))]);
if(process.env.MKT10_PREVIEW_SEED==='1')await c.book(99,'test@example.invalid',owner.referral_token,{customer_name:'TEST Tipsad kund',email_confirmed_at:new Date().toISOString(),rut_choice:'Nej, jag vill inte använda RUT-avdrag'});
// A second independent customer card is intentionally present before migration.
let queue=Promise.resolve();const serial=fn=>{const task=queue.then(fn);queue=task.catch(()=>{});return task;};
const clientScript=String.raw`
const send=async body=>{const r=await fetch('/test-api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return r.json()};
const session={access_token:'LOCAL-TEST',user:{id:'10000000-0000-4000-8000-000000000001',email:'admin@example.invalid'}};
const client={auth:{getSession:async()=>({data:{session}}),getUser:async()=>({data:{user:session.user}}),onAuthStateChange(){return{data:{subscription:{unsubscribe(){}}}}},mfa:{getAuthenticatorAssuranceLevel:async()=>({data:{currentLevel:'aal2',nextLevel:'aal2'}}),listFactors:async()=>({data:{totp:[],all:[]}})},signOut:async()=>({})},rpc:(name,args={})=>send({name,args}),from(table){let filters=[],single=false,patch;const q={select(){return q},eq(k,v){filters.push([k,v]);return q},neq(){return q},in(){return q},is(){return q},not(){return q},gte(){return q},lte(){return q},gt(){return q},lt(){return q},or(){return q},order(){return q},limit(){return q},range(){return q},single(){single=true;return q},maybeSingle(){single=true;return q},update(value){patch=value;return q},then(resolve,reject){return send({table,filters,single,patch}).then(resolve,reject)}};return q},channel(){return{on(){return this},subscribe(){return this}}},removeChannel(){},storage:{from(){return{createSignedUrl:async()=>({error:{message:'Ingen lagring i testmiljön'}})}}}};
window.supabase={createClient:()=>client};`;
const bridge=`(()=>{const native=window.fetch.bind(window);window.fetch=(input,options={})=>{const u=new URL(typeof input==='string'?input:input.url,location.href);if(u.origin===location.origin)return native(input,options);if(u.hostname==='xeyippgcoqfskcmqzazx.supabase.co' && u.pathname.startsWith('/functions/v1/'))return native('/functions/'+u.pathname.split('/').pop(),options);if(u.hostname==='xeyippgcoqfskcmqzazx.functions.supabase.co')return native('/functions/'+u.pathname.slice(1),options);if(u.hostname==='xeyippgcoqfskcmqzazx.supabase.co' && u.pathname.includes('/rpc/'))return native('/test-api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:u.pathname.split('/').pop(),args:JSON.parse(options.body||'{}')})}).then(async r=>{const x=await r.json();return new Response(JSON.stringify(x.data),{status:x.error?400:200,headers:{'Content-Type':'application/json'}})});return Promise.reject(Error('Externa anrop avstängda'));};})();`;
const csp="default-src 'self'; connect-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; object-src 'none'; frame-src 'none'; form-action 'self'";
const server=http.createServer(async(req,res)=>{try{
 if(req.headers.host!==`127.0.0.1:${port}`) {res.writeHead(403);return res.end();}
 const url=new URL(req.url,`http://127.0.0.1:${port}`);res.setHeader('Cache-Control','no-store');res.setHeader('Content-Security-Policy',csp);
 const json=(data,status=200)=>{res.statusCode=status;res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(data));};
 if(url.pathname==='/functions/booked-slots')return json({bookings:serialize((await c.db.query("select booking_date,booking_time from bookings where status in ('pending','confirmed')")).rows).map(b=>({date:b.booking_date,time:b.booking_time})),blockedDates:[],capacityOverrides:[]});
 if(url.pathname==='/booking.js'){res.setHeader('Content-Type','text/javascript');return res.end((await readFile(path.join(root,'booking.js'),'utf8')).replace('const REGULAR_BOOKING_SEASON_CLOSED = true;', 'const REGULAR_BOOKING_SEASON_CLOSED = false;').replace('if (!hasInvitation && !activeInquiry && !capacity?.enabled) {','if (REGULAR_BOOKING_SEASON_CLOSED && !hasInvitation && !activeInquiry && !capacity?.enabled) {').replace('    regularBookingExperience.hidden = false;', `    document.title = 'Testboka fönsterputs | Berga Fönsterputs';
    byId('bookingTitle').textContent = 'Boka din fönsterputs';
    byId('bookingEyebrow').textContent = 'MKT-10 · Testbokning';
    byId('bookingIntroCopy').textContent = 'Välj tjänst och en ledig helg. Bokningen och alla mejl sparas bara i testmiljön.';
    const testBenefits = document.querySelector('.booking-trust-list'); if (testBenefits) testBenefits.hidden = true;
    document.querySelectorAll('a[href$="#paxning"]').forEach(link => { link.textContent = 'Boka fönsterputs'; link.href = 'bokning.html'; });
    regularBookingExperience.hidden = false;`));}
 if(url.pathname==='/preview-client.js'){res.setHeader('Content-Type','text/javascript');return res.end(clientScript);}
 if(req.method==='POST'){
 let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>32768)throw Error('Too large');}const body=JSON.parse(raw||'{}');
 return await serial(async()=>{
 if(url.pathname==='/test-api'){
 if(body.name==='capacity_status')return json({data:{enabled:false}});
 if(body.name)return json({data:null,error:{message:'Övriga adminfunktioner är avstängda i MKT-10-testmiljön.'}});
 if(!['bookings','customers','referral_rewards'].includes(body.table))return json({data:body.single?null:[],error:null});
 if(body.patch){if(body.table!=='bookings')throw Error('Read only');const allowed=new Set(['status','completed_at','payment_status','paid_at','rut_application_status']);const keys=Object.keys(body.patch);if(keys.some(k=>!allowed.has(k)))return json({data:null,error:{message:'Endast jobb- och betalstatus i testmiljön'}});const id=body.filters.find(([k])=>k==='id')?.[1];await c.db.query(`update bookings set ${keys.map((k,i)=>k+'=$'+(i+1)).join(',')} where id::text=$${keys.length+1}`,[...keys.map(k=>body.patch[k]),String(id)]);}
 let rows=serialize((await c.db.query(`select * from ${body.table}`)).rows);for(const [k,v]of body.filters||[])rows=rows.filter(r=>String(r[k])===String(v));return json({data:body.single?rows[0]||null:rows,error:null});
 }
 if(url.pathname==='/test/qualify'){await c.qualify(Number(body.id),body.order||['completed','paid']);return json({ok:true});}
 if(url.pathname==='/test/invitation'){runtime.invitation.email=body.email;return json({ok:true});}
 const name=url.pathname.split('/').at(-1);
 if(name==='booking-invitation')return json({active:true,date:'2027-04-10',invitationType:'spring_priority',windowStart:'2027-03-01',windowEnd:'2027-06-15',email:runtime.invitation.email,expiresAt:'2027-06-16T00:00:00Z'});
 if(name==='booked-slots')return json({bookings:[],blockedDates:[],capacityOverrides:[]});
 if(!runtime.handlers[name])return json({error:'Inte tillgängligt i testmiljön'},400);
 // A copied referral URL can be tested without exposing invitation setup.
 // Only this isolated preview auto-confirms through a synthetic invitation.
 if(name==='create-booking' && !body.invitationToken){runtime.invitation.email=body.email;runtime.invitation.invitation_type='reserved_date';runtime.invitation.booking_date=body.date;body.invitationToken='a'.repeat(43);}
 const headers=['complete-booking','admin-rut-details'].includes(name)?{authorization:'Bearer '+adminJwt}:{};
 const result=await runtime.invoke(name,body,headers);return json(await result.json(),result.status);
 });
 }
 if(url.pathname==='/test/state')return json({bookings:serialize((await c.db.query('select * from bookings')).rows),rewards:await c.rewards(),messages:runtime.messages});
 if(url.pathname==='/') {res.setHeader('Content-Type','text/html; charset=utf-8');return res.end((await readFile(new URL('./referrals-launcher.html',import.meta.url),'utf8')).replace('__REFERRAL_TOKEN__',owner.referral_token));}
 if(url.pathname==='/test/guldmejl'){res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'");res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(buildReferralRewardEmail({email:owner.email,siteUrl:`http://127.0.0.1:${port}`}).html);}
 const mailMatch=url.pathname.match(/^\/test\/mail\/(\d+)$/);
 if(mailMatch){const mail=runtime.messages[Number(mailMatch[1])];if(!mail){res.writeHead(404);return res.end('Testmejlet finns inte.');}res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'");res.setHeader('Content-Type','text/html; charset=utf-8');if(mail.subject==='Din tipsrabatt på 200 kr är klar'){const id=String(mail.key || '').replace(/^referral-reward-/,'');const reward=(await c.db.query('select used_booking_id from referral_rewards where id::text=$1',[id])).rows[0];return res.end(buildReferralRewardEmail({email:mail.to[0],siteUrl:`http://127.0.0.1:${port}`,used:Boolean(reward?.used_booking_id)}).html);}return res.end(mail.html || '<p>Testmejlet saknar HTML.</p>');}
 if(!/^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9._-]+\.(html|css|js|mjs|jpg|jpeg|png|svg|webmanifest)$/.test(url.pathname))throw Error('Not found');
 let content=await readFile(path.join(root,url.pathname));
 if(url.pathname.endsWith('.html')){let s=content.toString().replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/,'').replace(/<script src="vendor\/supabase[^>]*><\/script>/,'<script src="/preview-client.js"></script>');s=s.replace(/(<head[^>]*>)/,`$1<script>${bridge}</script>`);s=s.replace(/(<body[^>]*>)/,'$1<p style="padding:8px;background:#d9f0e2;text-align:center">MKT-10 LOKAL TEST · Testkunder · Testutskick · Inga produktionsanrop</p>');content=s;}
 const ext=path.extname(url.pathname);res.setHeader('Content-Type',({'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.png':'image/png','.jpeg':'image/jpeg','.jpg':'image/jpeg','.svg':'image/svg+xml'})[ext]||'application/json');res.end(content);
}catch(e){console.error(e.message);res.writeHead(500);res.end('Testmiljö: '+e.message);}});
server.listen(port,'127.0.0.1',()=>console.log(`MKT-10 lokal testmiljö http://127.0.0.1:${port}/`));

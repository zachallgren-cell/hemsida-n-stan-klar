import {readFile} from 'node:fs/promises';
// Test transport only: real Edge handlers and migration, synthetic PostgreSQL,
// captured messages and no external network requests.
import {emailModule} from './email-fixtures.mjs';
import {validatePractical} from '../../supabase/functions/_shared/work-order-validation.ts';
import {adminId} from './work-order-db.mjs';
export const adminJwt='test.'+Buffer.from(JSON.stringify({aal:'aal2'})).toString('base64url')+'.test';
export async function referralRuntime(c,{siteUrl='https://example.invalid'}={}){
 const messages=[],handlers={},invitation={email:'test@example.invalid',id:1};let nextId=100;
 const columns=new Set((await c.db.query("select column_name from information_schema.columns where table_schema='public' and table_name='bookings'")).rows.map(r=>r.column_name));
 // Payment output columns needed by the real completion handler.
 for(const [name,type] of Object.entries({payment_provider:'text',payment_email_sent_at:'timestamptz',swish_amount:'numeric',invoice_reference:'text',actual_work_hours:'numeric',rut_requested_amount:'numeric',swish_reference:'text',swish_sent_at:'timestamptz'})){
  if(!columns.has(name)){await c.db.exec(`alter table bookings add column ${name} ${type}`);columns.add(name);}
 }
 await c.db.exec('create table if not exists rut_submissions(booking_id text,expires_at timestamptz);create table if not exists rut_submission_access_log(booking_id text,admin_user_id uuid,action text)');
 for (const [file,name] of [['20260715010000_restrict_rut_link_reissue.sql','admin_mark_booking_completed'],['20260715000000_secure_manual_rut.sql','admin_manage_rut_submission']]) {
  const sql=await readFile(new URL('../../supabase/migrations/'+file,import.meta.url),'utf8');
  const start=sql.indexOf('create or replace function public.'+name+'('),end=sql.indexOf('$$;',start)+3;
  await c.db.exec(sql.slice(start,end));
 }
 const env={SUPABASE_URL:'https://database.invalid',SUPABASE_SERVICE_ROLE_KEY:'LOCAL-TEST',SUPABASE_ANON_KEY:'TEST',RESEND_API_KEY:'LOCAL-TEST',BOOKING_FROM_EMAIL:'test@example.invalid',BOOKING_NOTIFICATION_EMAIL:'admin@example.invalid',PUBLIC_SITE_URL:siteUrl};
 async function localFetch(raw,options={}){
 const url=new URL(raw),body=options.body?JSON.parse(options.body):null;
 if(raw==='https://api.resend.com/emails'){
 if(siteUrl.startsWith('http://127.0.0.1:'))for(const field of ['html','text'])if(body[field])body[field]=body[field].replaceAll('https://example.invalid',siteUrl);
 const key=options.headers['Idempotency-Key'];if(!messages.some(m=>key && m.key===key))messages.push({...body,key});return Response.json({id:'TEST-MAIL'});
 }
 if(url.origin!==env.SUPABASE_URL)throw Error('External requests disabled: '+url.origin);
 if(url.pathname==='/auth/v1/user')return Response.json({id:adminId});
 if(url.pathname.includes('/rpc/')){
 const name=url.pathname.split('/').at(-1);
 if(name==='consume_booking_rate_limit')return Response.json(true);
 if(name==='finalize_booking_invitation'){await c.db.query("update bookings set status='confirmed',email_confirmed_at=now() where id::text=$1",[body.p_booking_id]);return Response.json(true);}
 if(name==='discard_unconfirmed_booking'){await c.db.query('delete from bookings where id::text=$1',[body.p_booking_id]);return Response.json(true);}
 if(['claim_due_booking_reminders','claim_due_recurrence_invitations'].includes(name))return Response.json([]);
 if(['referral_customer_summary','referral_price_preview','referral_booking_preview','claim_referral_emails','admin_mark_booking_completed','admin_manage_rut_submission'].includes(name))return Response.json(await c.rpc(name,Object.values(body||{})));
 throw Error('Unsupported test RPC '+name);
 }
 const table=url.pathname.split('/').at(-1);
 if(table==='booking_invitations')return Response.json(url.searchParams.has('token_hash')?[{...invitation,invitation_type:invitation.invitation_type || 'spring_priority',window_start:'2027-03-01',window_end:'2027-06-15',expires_at:'2027-06-16T00:00:00Z',status:'active'}]:[]);
 if(table==='booking_blocked_dates'||table==='booking_capacity_overrides')return Response.json([]);
 if(table==='spring_2027_reservations')return Response.json([{referral_token_input:invitation.savedReferralToken || null}]);
 if(!['bookings','referral_rewards'].includes(table))throw Error('Unsupported test table '+table);
 const args=[],filters=[];
 for(const [name,value] of url.searchParams){
 if(['select','limit','order'].includes(name))continue;
 if(!/^[a-z_]+$/.test(name))throw Error('Unsafe test column');
 const op=value.startsWith('eq.')?'=':value.startsWith('gt.')?'>':null;
 if(op){args.push(value.slice(3));filters.push(`${name}::text ${op} $${args.length}`);}
 else if(value.startsWith('in.(')){const states=value.slice(4,-1).split(',');args.push(states);filters.push(`${name}=any($${args.length})`);}
 }
 const where=filters.length?' where '+filters.join(' and '):'';
 if(options.method==='POST'){
 nextId=Math.max(nextId,Number((await c.db.query('select coalesce(max(id),0) id from bookings')).rows[0].id))+1;
 const row={...body,id:nextId};
 row.management_token_hash=await hash(row.management_token);row.management_token_expires_at='2027-07-01T00:00:00Z';
 const keys=Object.keys(row).filter(k=>columns.has(k));
 const saved=await c.db.query(`insert into bookings(${keys.join(',')}) values(${keys.map((_,i)=>'$'+(i+1))}) returning *`,keys.map(k=>row[k]));
 return Response.json(serialize(saved.rows));
 }
 if(options.method==='PATCH'){
 const keys=Object.keys(body).filter(k=>table!=='bookings'||columns.has(k));
 const assignments=keys.map(k=>{args.push(body[k]);return `${k}=$${args.length}`;});
 await c.db.query(`update ${table} set ${assignments.join(',')}${where}`,args);return new Response(null,{status:204});
 }
 return Response.json(serialize((await c.db.query(`select * from ${table}${where}`,args)).rows));
 }
 for(const name of ['create-booking','manage-booking','complete-booking','validate-discount','send-booking-reminders','admin-rut-details','booking-invitation']){
 await emailModule(name,[],{URLSearchParams,TextDecoder,atob,Uint8Array,validatePractical,fetch:localFetch,Deno:{env:{get:k=>name==='send-booking-reminders' && k==='PUBLIC_SITE_URL' ? 'https://example.invalid' : env[k]},serve:fn=>handlers[name]=fn}});
 }
 const invoke=(name,body,headers={})=>handlers[name](new Request('https://example.invalid/'+name,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)}));
 return {messages,handlers,invitation,invoke};
}
export function serialize(rows){return rows.map(row=>Object.fromEntries(Object.entries(row).map(([k,v])=>[k,v instanceof Date?(/^(booking_date|capacity_second_date)$/.test(k)?v.toISOString().slice(0,10):v.toISOString()):v])));}
export async function hash(token){return Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))).toString('hex');}
export const referralPayload=(email='test@example.invalid')=>({name:'TEST Ny kund',email,phone:'0700000000',boatSize:'En våning',housingType:'En våning',rutChoice:'Ja, skicka säkert RUT-formulär via bekräftelsemejl',windowCount:'10 fönster totalt',serviceScope:'Invändig + utvändig',addons:'8 utan spröjs, 2 med spröjs, 0 extra fönster',transportType:'Fastland',date:'2027-04-10',time:'10:00',location:'Testvägen 1',postalCode:'18400',invitationToken:'a'.repeat(43),consentAccepted:true,formStartedAt:String(Date.now()-10000)});

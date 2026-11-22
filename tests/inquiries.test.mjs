import test from 'node:test';
import assert from 'node:assert/strict';
import {inquiryDatabase,adminId,martinId} from './helpers/inquiry-db.mjs';
import {outsiderId} from './helpers/recruitment-db.mjs';
const id='30000000-0000-4000-8000-000000000001';
test('ADM-03: contact without booking, customer link, handover, correct recipient, reminders, history and closed cases',async()=>{
 const {db,as,rpc,save}=await inquiryDatabase();
 try{
  const customer=(await db.query('select id from customers')).rows[0].id;
  const original=await as(adminId,()=>save(id,0,{customer_id:customer}));
  assert.equal(original.status,'Ny');assert.equal(original.responsible,'Zacke');assert.equal(original.customer_id,customer);
  assert.equal((await db.query('select * from bookings')).rows.length,0);
  assert.equal((await as(adminId,()=>save(id))).id,id,'retry creates only one case');
  await as(adminId,()=>rpc('inquiry_refresh_notifications'));
  await as(adminId,()=>rpc('inquiry_refresh_notifications'));
  assert.equal((await db.query("select * from inquiry_notifications where kind='follow_up'")).rows.length,1);
  const next=await as(adminId,()=>save(id,1,{responsible:'Martin',status:'Pågår',notes:'TEST anteckning\nMartin ringde'}));
  await as(martinId,()=>rpc('inquiry_refresh_notifications'));
  const martin=await as(martinId,()=>db.query('select * from inquiry_notifications'));
  assert.equal(martin.rows.length,2);assert.ok(martin.rows.every(n=>n.recipient==='Martin'));
  assert.equal((await as(adminId,()=>db.query('select * from inquiry_notifications'))).rows.length,0,'former owner has no active notifications');
  await as(martinId,()=>rpc('inquiry_read_notification',[martin.rows[1].id]));
  await as(martinId,()=>rpc('inquiry_refresh_notifications'));
  assert.equal((await as(martinId,()=>db.query('select * from inquiry_notifications where read_at is null'))).rows.length,1);
  await assert.rejects(as(adminId,()=>save(id,1)),/ändrats/);
  await as(martinId,()=>save(id,next.revision,{responsible:'Martin',status:'Avslutad'}));
  const before=(await db.query('select * from inquiry_notifications')).rows.length;
  await as(martinId,()=>rpc('inquiry_refresh_notifications'));
  assert.equal((await db.query('select * from inquiry_notifications')).rows.length,before);
  assert.equal((await as(martinId,()=>db.query("select * from inquiry_notifications where kind='follow_up'"))).rows.length,0);
  const history=(await as(martinId,()=>db.query('select * from inquiry_history order by revision'))).rows;
  assert.equal(history.length,3);assert.equal(history[0].snapshot.notes,'TEST anteckning');assert.match(history[1].snapshot.notes,/Martin ringde/);
  await assert.rejects(as(martinId,()=>rpc('inquiry_prepare_booking',[id])),/avslutat/);
 }finally{await db.close();}
});
test('ADM-03: atomic booking commit, rollback, uniqueness, permissions and capabilities',async()=>{
 const {db,as,rpc,save}=await inquiryDatabase();
 try{
  await as(adminId,()=>save(id));
  for(const [user,aal] of [[outsiderId,'aal2'],[adminId,'aal1']]){
   await assert.rejects(as(user,()=>save(crypto.randomUUID()),aal),/admin/);
   assert.equal((await as(user,()=>db.query('select * from inquiries'),aal)).rows.length,0);
   await assert.rejects(as(user,()=>rpc('inquiry_prepare_booking',[id]),aal),/admin/);
  }
  await assert.rejects(as(adminId,()=>db.exec("update inquiries set status='Bokad'")),/permission denied/);
  await assert.rejects(as(adminId,()=>save(id,1,{status:'Bokad'})),/bokning först/);
  const intent=await as(martinId,()=>rpc('inquiry_prepare_booking',[id]));
  assert.equal((await db.query('select status from inquiries')).rows[0].status,'Ny','opening/canceling does not change state');
  await assert.rejects(as(adminId,()=>rpc('inquiry_booking_context',[intent.token])),/permission denied/);
  await assert.rejects(as(null,()=>db.query('select * from inquiries'),'aal1','anon'),/permission denied/);
  await db.exec('begin');await db.query("insert into bookings(inquiry_id,status) values($1,'awaiting_confirmation')",[id]);await db.exec('rollback');
  assert.equal((await db.query('select status from inquiries')).rows[0].status,'Ny','failed transaction preserves inquiry');
  await db.query("insert into bookings(inquiry_id,status) values($1,'awaiting_confirmation')",[id]);
  assert.equal((await db.query('select status from inquiries')).rows[0].status,'Bokad');
  await assert.rejects(db.query("insert into bookings(inquiry_id,status) values($1,'awaiting_confirmation')",[id]),/redan bokat/);
  assert.equal((await db.query('select * from bookings')).rows.length,1);
  await as(adminId,()=>rpc('inquiry_refresh_notifications'));
  assert.equal((await db.query("select * from inquiry_notifications where kind='follow_up'")).rows.length,0);
  const context=await rpc('inquiry_booking_context',[intent.token]);assert.ok(context.bookingId);
  await db.exec("update private.inquiry_booking_intents set expires_at=now()-interval '1 second'");
  assert.equal(await rpc('inquiry_booking_context',[intent.token]),null);
 }finally{await db.close();}
});
test('ADM-03: same follow-up is not repeated on active status change; new date and handled follow-ups; customer cards derived from bookings reuse CRM',async()=>{
 const {db,as,rpc,save}=await inquiryDatabase();
 try{
  await db.exec("insert into bookings(customer_name,email,phone) values('TEST Befintlig bokningskund','old@example.invalid','0700000001')");
  const booking=(await db.query('select id from bookings')).rows[0].id;
  let row=await as(adminId,()=>save(id,0,{booking_customer_id:String(booking)}));
  assert.ok(row.customer_id);assert.equal((await db.query('select display_name from customers where id=$1',[row.customer_id])).rows[0].display_name,'TEST Befintlig bokningskund');
  const second=await as(adminId,()=>save(crypto.randomUUID(),0,{booking_customer_id:String(booking),follow_up_date:''}));assert.equal(second.customer_id,row.customer_id);
  await as(adminId,()=>rpc('inquiry_refresh_notifications'));
  row=await as(adminId,()=>save(id,row.revision,{status:'Pågår',customer_id:row.customer_id}));await as(adminId,()=>rpc('inquiry_refresh_notifications'));
  assert.equal((await db.query("select * from inquiry_notifications where kind='follow_up'")).rows.length,1,'same date and owner get only one reminder');
  row=await as(adminId,()=>save(id,row.revision,{follow_up_date:'2099-01-01'}));await as(adminId,()=>rpc('inquiry_refresh_notifications'));
  assert.equal((await as(adminId,()=>db.query("select * from inquiry_notifications where kind='follow_up'"))).rows.length,0,'new date invalidates former reminder');
  row=await as(adminId,()=>save(id,row.revision,{follow_up_date:''}));await as(adminId,()=>rpc('inquiry_refresh_notifications'));
  assert.equal((await as(adminId,()=>db.query("select * from inquiry_notifications where kind='follow_up'"))).rows.length,0);
  await assert.rejects(as(adminId,()=>save(id,row.revision,{follow_up_date:'2027-3-1'})),/giltigt/);
  await assert.rejects(as(adminId,()=>save(id,null)),/revision/);
 }finally{await db.close();}
});

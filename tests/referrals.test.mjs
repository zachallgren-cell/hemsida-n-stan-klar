import test from 'node:test';
import assert from 'node:assert/strict';
import {referralDatabase} from './helpers/referral-db.mjs';
import {adminId,otherId} from './helpers/work-order-db.mjs';
import {emailModule} from './helpers/email-fixtures.mjs';
import {referralLink} from '../supabase/functions/_shared/referrals.ts';

test('MKT-10 legacy and new cards have stable unique opaque links; invalid, existing and own referrals do not earn',async()=>{
 const c=await referralDatabase();try{
 const old=await c.card('old@example.invalid'),card=await c.card('card@example.invalid');
 assert.ok(old.referral_token);assert.notEqual(old.referral_token,card.referral_token);
 const a=await c.book(1,'new@example.invalid',old.referral_token);
 assert.equal(a.referred_by_customer_id,old.id);
 const self=await c.book(2,'old@example.invalid',old.referral_token);
 const existing=await c.book(3,'card@example.invalid',old.referral_token);
 const invalid=await c.book(4,'invalid@example.invalid','not-a-uuid');
 for(const row of [self,existing,invalid]){assert.equal(row.referred_by_customer_id,null);await c.qualify(row.id);}
 assert.equal((await c.rewards()).length,0);
 const summaries=await Promise.all(Array.from({length:10},()=>c.rpc('referral_customer_summary',['9'])));
 assert.ok(summaries.every(s=>s.token===old.referral_token));
 await c.db.query('update customers set referral_token=gen_random_uuid() where id=$1',[old.id]);
 assert.equal((await c.card(old.email)).referral_token,old.referral_token);
 assert.equal(referralLink('https://example.invalid/',old.referral_token),`https://example.invalid/bokning.html?tips=${old.referral_token}`);
 }finally{await c.db.close();}
});

test('MKT-10 both status orders, repeat updates, two reusable referrals, single-credit bookings and code priority',async()=>{
 const c=await referralDatabase();try{
 const owner=await c.card('old@example.invalid');
 for(const [id,order] of [[1,['completed','paid']],[2,['paid','completed']]]){
 await c.book(id,`friend${id}@example.invalid`,owner.referral_token);
 await c.qualify(id,[order[0]]);assert.equal((await c.rewards()).length,id-1);
 await c.qualify(id,[order[1]]);await Promise.all([c.qualify(id),c.qualify(id)]);
 assert.equal((await c.rewards()).length,id);
 }
 const code=await c.book(3,owner.email,null,{discount_code_id:1,discount_code:'SUMMER',discount_amount:100,price:849});
 assert.equal(code.referral_reward_id,null);assert.equal((await c.rpc('referral_customer_summary',['9'])).available,2);
 const [a,b,d]=await Promise.all([c.book(4,owner.email),c.book(5,owner.email),c.book(6,owner.email)]);
 for(const row of [a,b]){assert.equal(row.price,'749');assert.equal(row.discount_amount,200);assert.equal(row.labor_cost_before_rut,'1198');assert.equal(row.rut_deduction,'599');assert.equal(row.price_before_rut,'1348');}
 assert.notEqual(a.referral_reward_id,b.referral_reward_id);assert.equal(d.referral_reward_id,null);
 assert.equal((await c.rpc('referral_customer_summary',['9'])).available,0);
 assert.equal((await c.rewards()).filter(r=>r.used_booking_id).length,2);
 }finally{await c.db.close();}
});

test('MKT-10 unconfirmed cancellation/deletion releases usage; confirmed cancellation retains existing discount rule',async()=>{
 const c=await referralDatabase();try{
 const owner=await c.card('old@example.invalid');await c.book(1,'friend@example.invalid',owner.referral_token);await c.qualify(1);
 const a=await c.book(2,owner.email,null,{status:'awaiting_confirmation'});
 await c.db.exec("update bookings set status='cancelled' where id=2");
 const b=await c.book(3,owner.email,null,{status:'awaiting_confirmation'});assert.equal(a.referral_reward_id,b.referral_reward_id);
 await c.db.exec('delete from bookings where id=3');
 const d=await c.book(4,owner.email);assert.equal(a.referral_reward_id,d.referral_reward_id);
 await c.db.exec("update bookings set status='cancelled' where id=4");assert.equal((await c.rpc('referral_customer_summary',['9'])).available,0);
 }finally{await c.db.close();}
});

test('MKT-10 outbox leases, retries use same mail key, acknowledgement prevents repeats and expiry requires review',async()=>{
 const c=await referralDatabase();try{
 const owner=await c.card('old@example.invalid');await c.book(1,'friend@example.invalid',owner.referral_token);await c.qualify(1);
 const headers={};let failAck=true;const deliveries=new Map();let attempts=0;
 const runtime=await emailModule('send-booking-reminders',['deliverReferralEmails'],{fetch:async(url,options)=>{
 if(url.endsWith('/rpc/claim_referral_emails'))return Response.json(await c.rpc('claim_referral_emails'));
 if(url==='https://api.resend.com/emails'){attempts++;deliveries.set(options.headers['Idempotency-Key'],JSON.parse(options.body));return Response.json({id:'test-mail'});}
 if(options.method==='PATCH'){if(failAck){failAck=false;return new Response('',{status:500});}await c.db.query('update referral_rewards set email_sent_at=now() where kind=\'reward\'');return new Response(null,{status:204});}
 throw new Error(url);
 }});
 const config={supabaseUrl:'https://db.invalid',serviceRoleKey:'TEST',resendApiKey:'TEST',fromEmail:'test@example.invalid',contactEmail:'test@example.invalid'};
 await assert.rejects(runtime.deliverReferralEmails(config));
 await runtime.deliverReferralEmails(config);assert.equal(attempts,1);
 await c.db.exec("update referral_rewards set email_claimed_at=now()-interval '6 minutes'");
 await runtime.deliverReferralEmails(config);await runtime.deliverReferralEmails(config);
 assert.equal(attempts,2);assert.equal(deliveries.size,1);assert.equal([...deliveries.values()][0].to[0],owner.email);
 await c.db.exec("update referral_rewards set email_sent_at=null,email_claimed_at=null,email_first_attempt_at=now()-interval '24 hours'");
 assert.equal((await c.rpc('claim_referral_emails')).length,0);
 }finally{await c.db.close();}
});

test('MKT-10 admin RLS and service RPC boundaries',async()=>{
 const c=await referralDatabase();try{
 const owner=await c.card('old@example.invalid');await c.book(1,'friend@example.invalid',owner.referral_token);await c.qualify(1);
 assert.equal((await c.as(adminId,'aal2',()=>c.db.query("select * from referral_rewards where kind='reward'"))).rows.length,1);
 assert.equal((await c.as(otherId,'aal2',()=>c.db.query("select * from referral_rewards where kind='reward'"))).rows.length,0);
 for(const name of ['referral_customer_summary','referral_price_preview'])await assert.rejects(c.as(otherId,'aal2',()=>c.rpc(name,['9'])) ,/permission denied/);
 await assert.rejects(c.as(null,null,()=>c.db.query("select * from referral_rewards where kind='reward'"),'anon'),/permission denied/);
 }finally{await c.db.close();}
});

test('MKT-10 a failed insert rolls back credit consumption and an AAL1 admin cannot read rewards',async()=>{
 const c=await referralDatabase();try{
 const owner=await c.card('old@example.invalid');await c.book(1,'friend@example.invalid',owner.referral_token);await c.qualify(1);
 await assert.rejects(c.book(9,owner.email),/duplicate key/);
 assert.equal((await c.rpc('referral_customer_summary',['9'])).available,1);
 assert.equal((await c.as(adminId,'aal1',()=>c.db.query("select * from referral_rewards where kind='reward'"))).rows.length,0);
 const upper=await c.book(2,' OLD@example.invalid ',owner.referral_token);
 assert.equal(upper.customer_id,owner.id);assert.equal(upper.referred_by_customer_id,null);
 }finally{await c.db.close();}
});

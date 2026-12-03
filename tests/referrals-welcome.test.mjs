import test from 'node:test';
import assert from 'node:assert/strict';
import {referralDatabase} from './helpers/referral-db.mjs';
import {referralRuntime,referralPayload} from './helpers/referral-runtime.mjs';

test('MKT-10 both sides: welcome quote and 200 kr now, separate 200 kr after completed and paid',async()=>{
 const c=await referralDatabase();try{
 const r=await referralRuntime(c),owner=await c.card('old@example.invalid');
 const quote=async(email,token=owner.referral_token)=>{const response=await r.invoke('validate-discount',{referralPreview:true,email,referralToken:token});assert.equal(response.status,200,await response.clone().text());return response.json();};
 assert.deepEqual(await quote(''),{amount:200,kind:'welcome'});
 assert.deepEqual(await quote('new@example.invalid'),{amount:200,kind:'welcome'});
 assert.deepEqual(await quote(owner.email),{amount:0,kind:null});
 assert.deepEqual(await quote('new@example.invalid','not-valid'),{amount:0,kind:null});
 r.invitation.email='new@example.invalid';
 r.invitation.spring_reservation_id=crypto.randomUUID();r.invitation.savedReferralToken=owner.referral_token;
 const invitation=await r.invoke('booking-invitation',{action:'details',token:'a'.repeat(43)});assert.equal(invitation.status,200,await invitation.clone().text());assert.equal((await invitation.json()).referralToken,owner.referral_token);
 const response=await r.invoke('create-booking',{...referralPayload(r.invitation.email),serviceScope:'Endast utvändig',referralToken:owner.referral_token});assert.equal(response.status,200,await response.clone().text());const receipt=await response.json();
 assert.equal(receipt.price,749);assert.equal(receipt.originalPrice,949);assert.equal(receipt.discountAmount,200);assert.equal(receipt.referralDiscountKind,'welcome');assert.equal(receipt.discountCode,'VAN200');assert.equal(receipt.laborCostBeforeRut,1198);assert.equal(receipt.rutDeduction,599);
 const welcome=(await c.db.query("select * from referral_rewards where kind='welcome'")).rows;
 assert.equal(welcome.length,1);assert.equal(welcome[0].used_booking_id,String(receipt.bookingId));assert.equal(welcome[0].customer_id,welcome[0].referred_customer_id);
 assert.equal((await c.rpc('referral_customer_summary',['9'])).available,0);
 const confirmation=r.messages.find(m=>m.to[0]===r.invitation.email);assert.match(confirmation.html,/Välkomstrabatt/);assert.match(confirmation.html,/749 kr/);
 await r.invoke('send-booking-reminders',{});assert.equal(r.messages.filter(m=>m.subject==='Din tipsrabatt på 200 kr är klar').length,0);
 await c.qualify(receipt.bookingId,['paid']);assert.equal((await c.rewards()).length,0);
 await c.qualify(receipt.bookingId,['completed']);await c.qualify(receipt.bookingId);
 assert.equal((await c.rewards()).length,1);assert.equal((await c.rpc('referral_customer_summary',['9'])).available,1);
 for(let i=0;i<2;i++)await r.invoke('send-booking-reminders',{});
 assert.equal(r.messages.filter(m=>m.subject==='Din tipsrabatt på 200 kr är klar').length,1);assert.equal(r.messages.find(m=>m.subject==='Din tipsrabatt på 200 kr är klar').to[0],owner.email);
 assert.deepEqual(await quote(r.invitation.email),{amount:0,kind:null});
 const again=await r.invoke('create-booking',{...referralPayload(r.invitation.email),date:'2027-04-11',referralToken:owner.referral_token});assert.equal(again.status,200,await again.clone().text());assert.equal((await again.json()).discountAmount,0);
 assert.equal((await c.db.query("select count(*)::int n from referral_rewards where kind='welcome'")).rows[0].n,1);
 }finally{await c.db.close();}
});

test('MKT-10 welcome is single-use per identified customer, code priority saves it, cancellation releases the same credit',async()=>{
 const c=await referralDatabase();try{
 const owner=await c.card('old@example.invalid');
 const coded=await c.book(1,'coded@example.invalid',owner.referral_token,{discount_code_id:1,discount_code:'SUMMER',discount_amount:100,price:849});
 assert.equal(coded.referral_reward_id,null);assert.equal(coded.price,'849');assert.equal((await c.rpc('referral_customer_summary',['1'])).available,1);
 const a=await c.book(2,' CODED@example.invalid ',owner.referral_token,{status:'awaiting_confirmation'});
 assert.equal(a.referral_discount_kind,'welcome');assert.equal(a.discount_amount,200);assert.equal(a.referred_by_customer_id,null);
 await c.db.query("update bookings set status='cancelled' where id=2");
 const [b,d]=await Promise.all([c.book(3,'coded@example.invalid'),c.book(4,'coded@example.invalid')]);
 assert.equal(a.referral_reward_id,b.referral_reward_id);assert.equal(d.referral_reward_id,null);
 assert.equal((await c.db.query("select count(*)::int n from referral_rewards where kind='welcome'")).rows[0].n,1);
 const existing=await c.book(5,'card@example.invalid',owner.referral_token),self=await c.book(6,owner.email,owner.referral_token),bad=await c.book(7,'bad@example.invalid','invalid');
 for(const row of [existing,self,bad]){assert.equal(row.referral_reward_id,null);assert.equal(row.discount_amount,0);}
 await assert.rejects(c.book(9,'rollback@example.invalid',owner.referral_token),/duplicate key/);
 assert.equal((await c.db.query("select count(*)::int n from customers where email='rollback@example.invalid'")).rows[0].n,0);
 assert.equal((await c.db.query("select count(*)::int n from referral_rewards where kind='welcome'")).rows[0].n,1);
 }finally{await c.db.close();}
});

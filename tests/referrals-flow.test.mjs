import test from 'node:test';import assert from 'node:assert/strict';
import {referralDatabase} from './helpers/referral-db.mjs';
import {referralRuntime,referralPayload,adminJwt,hash} from './helpers/referral-runtime.mjs';

test('MKT-10 actual booking, portal, completion and reward mail handlers use the same persistent customer link and prices',async()=>{
 const c=await referralDatabase();try{
 const r=await referralRuntime(c);const owner=await c.card('old@example.invalid');
 const payload=referralPayload();
 const response=await r.invoke('create-booking',{...payload,referralToken:owner.referral_token});assert.equal(response.status,200,await response.clone().text());
 const receipt=await response.json();const booking=(await c.db.query('select * from bookings where id=$1',[receipt.bookingId])).rows[0];
 assert.equal(booking.referred_by_customer_id,owner.id);
 assert.equal(receipt.discountAmount,200);assert.equal(receipt.referralDiscountKind,'welcome');assert.equal(receipt.price,receipt.originalPrice-200);
 assert.equal((await c.rpc('referral_customer_summary',['9'])).available,0);
 const portal=await r.invoke('manage-booking',{action:'details',bookingId:String(booking.id),token:receipt.photoToken});assert.equal(portal.status,200,await portal.clone().text());
 const details=await portal.json();assert.ok(details.referral.link);assert.notEqual(details.referral.token,owner.referral_token);
 const wrong=await r.invoke('manage-booking',{action:'details',bookingId:String(booking.id),token:'c'.repeat(64)});assert.equal(wrong.status,403);
 const marked=await r.invoke('admin-rut-details',{action:'mark_completed',bookingId:booking.id},{authorization:'Bearer '+adminJwt});assert.equal(marked.status,200,await marked.clone().text());assert.equal((await c.rewards()).length,0);
 const completed=await r.invoke('complete-booking',{bookingId:booking.id,swishAmount:receipt.price,actualWorkHours:2,invoiceReference:'TEST-101'},{authorization:'Bearer '+adminJwt});assert.equal(completed.status,200,await completed.clone().text());
 const mail=r.messages.find(m=>m.subject.startsWith('Fönsterputsningen är klar'));
 assert.ok(mail.html.includes(details.referral.link));assert.ok(mail.text.includes(details.referral.link));
 const paid=await r.invoke('admin-rut-details',{action:'mark_paid',bookingId:booking.id},{authorization:'Bearer '+adminJwt});assert.equal(paid.status,200,await paid.clone().text());await c.qualify(booking.id);assert.equal((await c.rewards()).length,1);
 for(let i=0;i<2;i++){const sent=await r.invoke('send-booking-reminders',{});assert.equal(sent.status,200,await sent.clone().text());}
 assert.equal(r.messages.filter(m=>m.subject==='Din tipsrabatt på 200 kr är klar').length,1);
 const preview=await r.invoke('validate-discount',{referralPreview:true,email:owner.email});assert.equal((await preview.json()).amount,200);
 r.invitation.email=owner.email;
 const next=await r.invoke('create-booking',{...referralPayload(owner.email),date:'2027-04-11'});assert.equal(next.status,200,await next.clone().text());
 const booked=await next.json();assert.equal(booked.discountAmount,200);assert.equal(booked.discountCode,'TIPS200');
 assert.equal(booked.price,receipt.originalPrice-200);
 const confirmation=r.messages.find(m=>m.to[0]===owner.email&&m.subject.startsWith('Din bokning'));
 assert.match(confirmation.html,/Tipsrabatt/);assert.equal((await c.rpc('referral_customer_summary',['9'])).available,0);
 }finally{await c.db.close();}
});

test('MKT-10 actual booking ignores invalid referrals and retains the spring reservation referral in a later invitation',async()=>{
 const c=await referralDatabase();try{
 const r=await referralRuntime(c),owner=await c.card('old@example.invalid');
 let response=await r.invoke('create-booking',{...referralPayload(),referralToken:'invalid'});assert.equal(response.status,200,await response.clone().text());
 let id=(await response.json()).bookingId;assert.equal((await c.db.query('select referred_by_customer_id from bookings where id=$1',[id])).rows[0].referred_by_customer_id,null);
 r.invitation.email='spring@example.invalid';r.invitation.spring_reservation_id=crypto.randomUUID();r.invitation.savedReferralToken=owner.referral_token;
 response=await r.invoke('create-booking',{...referralPayload(r.invitation.email),date:'2027-04-11'});assert.equal(response.status,200,await response.clone().text());
 id=(await response.json()).bookingId;assert.equal((await c.db.query('select referred_by_customer_id from bookings where id=$1',[id])).rows[0].referred_by_customer_id,owner.id);
 }finally{await c.db.close();}
});

test('MKT-10 a legacy card and a new card both get their own exact portal link in completion mail',async()=>{
 const c=await referralDatabase();try{
 const r=await referralRuntime(c);const old=await c.card('old@example.invalid');
 await c.db.query("update bookings set management_token_hash=$1,management_token_expires_at='2027-07-01',completed_at=now(),price='949',labor_cost_before_rut=799,material_cost=150,transport_cost=0,rut_deduction=0,price_before_rut=949,rut_choice='Nej, jag vill inte använda RUT-avdrag' where id=9",[await hash('b'.repeat(64))]);
 await c.book(1,'second@example.invalid',null,{management_token_hash:await hash('c'.repeat(64)),management_token_expires_at:'2027-07-01',completed_at:new Date().toISOString(),status:'completed',rut_choice:'Ja, skicka säkert RUT-formulär via bekräftelsemejl'});
 const links=[];
 for(const [id,token]of [[9,'b'.repeat(64)],[1,'c'.repeat(64)]]){
  const portal=await r.invoke('manage-booking',{action:'details',bookingId:String(id),token});assert.equal(portal.status,200,await portal.clone().text());const link=(await portal.json()).referral.link;links.push(link);
  const complete=await r.invoke('complete-booking',{bookingId:id,swishAmount:949,invoiceReference:'TEST-'+id,actualWorkHours:2},{authorization:'Bearer '+adminJwt});assert.equal(complete.status,200,await complete.clone().text());
  const mail=r.messages.find(m=>m.subject.startsWith('Fönsterputsningen är klar')&&m.html.includes(link));assert.ok(mail);assert.ok(mail.text.includes(link));
 }
 assert.notEqual(links[0],links[1]);assert.ok(links[0].endsWith(old.referral_token));
 }finally{await c.db.close();}
});

test('MKT-10 actual spring intake saves the referral without analytics consent',async()=>{
 const {emailModule}=await import('./helpers/email-fixtures.mjs');let handler,saved;
 const env={SUPABASE_URL:'https://database.invalid',SUPABASE_SERVICE_ROLE_KEY:'TEST',RESEND_API_KEY:'TEST',BOOKING_FROM_EMAIL:'test@example.invalid',BOOKING_NOTIFICATION_EMAIL:'admin@example.invalid'};
 const token=crypto.randomUUID();
 await emailModule('submit-spring-pax',[],{Deno:{env:{get:k=>env[k]},serve:fn=>handler=fn},fetch:async(url,options)=>{
 if(url==='https://api.resend.com/emails')return Response.json({id:'TEST'});
 if(url.includes('/rpc/consume_booking_rate_limit'))return Response.json(true);
 if(url.includes('/spring_2027_reservations?')){saved=JSON.parse(options.body);return Response.json([{id:'TEST-PAX'}]);}
 throw Error('Unexpected request '+url);
 }});
 const response=await handler(new Request('https://example.invalid',{method:'POST',headers:{origin:'https://bergafonsterputs.se','Content-Type':'application/json'},body:JSON.stringify({requestId:crypto.randomUUID(),formStartedAt:String(Date.now()-10000),name:'TEST Tipsad',email:'test@example.invalid',phone:'0700000000',location:'Åkersberga',requestedPeriod:'april',serviceInterest:'exterior',referralToken:token,trackingConsent:false})}));
 assert.equal(response.status,200,await response.clone().text());assert.equal(saved.referral_token_input,token);assert.equal(saved.tracking_consent,false);
});

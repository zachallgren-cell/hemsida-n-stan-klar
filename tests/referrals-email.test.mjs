import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {buildReferralRewardEmail} from '../supabase/functions/_shared/referrals.ts';

test('Gold reward mail explains the actual booking rule and links to the normal booking flow',()=>{
 const email='test&quote@example.invalid';
 const message=buildReferralRewardEmail({email,siteUrl:'https://example.invalid/',contactEmail:'help@example.invalid'});
 const dom=new JSDOM(message.html),d=dom.window.document;
 assert.equal(d.documentElement.lang,'sv');assert.equal(d.querySelectorAll('html').length,1);assert.equal(d.querySelectorAll('script').length,0);
 const link=[...d.querySelectorAll('a')].find(a=>a.textContent==='Boka nästa puts');assert.equal(link.href,'https://example.invalid/bokning.html');assert.ok(!link.href.includes(email));
 assert.ok(d.body.textContent.includes(email));assert.match(message.html,/test&amp;quote@example.invalid/);
 for(const body of [d.body.textContent,message.text]){
  assert.match(body,/samma mejladress/);assert.match(body,/prisöversikten/);assert.match(body,/Ingen kod behövs/);assert.match(body,/redan sparad/);assert.match(body,/rabattkod/);assert.match(body,/200 kr/);
 }
 assert.equal(d.querySelector('img').getAttribute('alt'),'Berga Fönsterputs');
 dom.window.close();
});
test('An already consumed reward mail never promises the same 200 kr on another booking',()=>{
 const message=buildReferralRewardEmail({email:'test@example.invalid',siteUrl:'https://example.invalid',used:true});
 const dom=new JSDOM(message.html);
 assert.match(dom.window.document.body.textContent,/Redan använd/);assert.match(message.text,/redan.*använt/s);
 assert.doesNotMatch(dom.window.document.body.textContent,/Vi hittar rabatten/);assert.doesNotMatch(message.text,/drar av 200 kr/);
 dom.window.close();
});

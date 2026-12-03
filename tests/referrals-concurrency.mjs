// Optional real PostgreSQL integration check. Dependencies live outside the repo.
// MKT10_PG_MODULE_ROOT=/tmp/mkt10-postgres node tests/referrals-concurrency.mjs
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import path from 'node:path';import os from 'node:os';import net from 'node:net';
const require=createRequire(path.join(process.env.MKT10_PG_MODULE_ROOT || process.cwd(),'package.json'));
const {default:EmbeddedPostgres}=await import(pathToFileURL(require.resolve('embedded-postgres')));
const {Client}=require('pg');
const directory=await mkdtemp(path.join(os.tmpdir(),'mkt10-pg-'));
const reservation=net.createServer();await new Promise(r=>reservation.listen(0,'127.0.0.1',r));const port=reservation.address().port;await new Promise(r=>reservation.close(r));
const password=crypto.randomUUID();
const cluster=new EmbeddedPostgres({databaseDir:path.join(directory,'data'),user:'mkt10',password,port,persistent:false,createPostgresUser:false,postgresFlags:['-h','127.0.0.1','-k',directory],onLog(){},onError(){}});
const clients=[];let started=false;
try{
 await cluster.initialise();await cluster.start();started=true;
 const connect=async()=>{const client=new Client({host:'127.0.0.1',port,user:'mkt10',password,database:'postgres',application_name:'mkt10-concurrency'});await client.connect();clients.push(client);await client.query("set statement_timeout='5s'");return client;};
 const control=await connect(),a=await connect(),b=await connect();
 await control.query(`create role anon;create role authenticated;create role service_role;create schema private;
 create function private.is_booking_admin() returns boolean language sql as $$select true$$;
 create table customers(id uuid primary key default gen_random_uuid(),display_name text,email text,phone text);
 create unique index customers_normalized_email_idx on customers(lower(btrim(email))) where email is not null and btrim(email)<>'';
 create table bookings(id bigint primary key,customer_name text,email text,phone text,created_at timestamptz not null default now(),status text,booking_date date,completed_at timestamptz,payment_status text,paid_at timestamptz,stripe_paid_at timestamptz,price text,labor_cost_before_rut numeric,rut_deduction numeric,price_before_rut numeric,discount_amount integer,discount_code text,discount_code_id bigint);
 create table spring_2027_reservations(id uuid primary key);
 insert into customers(display_name,email) values('TEST Äldre kundkort','old@example.invalid');
 insert into bookings(id,customer_name,email,status) values(1,'TEST Historisk bokning','old@example.invalid','completed');`);
 await control.query(await readFile(new URL('../supabase/migrations/20261203185805_mkt10_customer_referrals.sql',import.meta.url),'utf8'));
 await control.query(await readFile(new URL('../supabase/migrations/20261203193917_mkt10_both_customers_discount.sql',import.meta.url),'utf8'));
 const owner=(await control.query("select * from customers where email='old@example.invalid'")).rows[0];
 const book=async(client,id,email,token=null)=>(await client.query(`insert into bookings(id,customer_name,email,status,payment_status,price,labor_cost_before_rut,rut_deduction,price_before_rut,referral_token_input) values($1,'TEST',$2,'confirmed','unpaid','949',1598,799,1748,$3) returning *`,[id,email,token])).rows[0];
 const count=async()=>Number((await control.query("select count(*) n from referral_rewards where kind='reward'")).rows[0].n);
 const available=async()=>Number((await control.query('select count(*) n from referral_rewards where customer_id=$1 and used_booking_id is null',[owner.id])).rows[0].n);
 const waitBlocked=async(client)=>{const pid=(await control.query('select pid from pg_stat_activity where pid=$1',[client.processID])).rows[0].pid;for(let i=0;i<100;i++){if((await control.query('select wait_event_type from pg_stat_activity where pid=$1',[pid])).rows[0].wait_event_type==='Lock')return;await new Promise(r=>setTimeout(r,10));}throw Error('Second PostgreSQL session never blocked on the held lock');};
 const linkRows=await Promise.all([a.query('select referral_customer_summary($1) s',['1']),b.query('select referral_customer_summary($1) s',['1'])]);
 assert.ok(linkRows.every(result=>result.rows[0].s.token===owner.referral_token));console.log('PASS stable legacy link from two independent PostgreSQL sessions');

 await a.query('begin');const first=await book(a,2,'friend@example.invalid',owner.referral_token);
 const sameCustomer=book(b,3,' FRIEND@example.invalid ',owner.referral_token);await waitBlocked(b);await a.query('commit');const duplicate=await sameCustomer;
 assert.equal(first.customer_id,duplicate.customer_id);assert.equal(first.referred_by_customer_id,owner.id);assert.equal(duplicate.referred_by_customer_id,null);assert.equal(first.discount_amount,200);assert.equal(first.referral_discount_kind,'welcome');assert.equal(duplicate.referral_reward_id,null);
 console.log('PASS overlapping identity creation: one customer, one first referral');

 await a.query('begin');await a.query("update bookings set completed_at=now(),status='completed' where id=2");assert.equal(await count(),0);
 const payment=b.query("update bookings set payment_status='paid' where id=2");await waitBlocked(b);assert.equal(await count(),0);await a.query('commit');await payment;
 await Promise.all([a.query("update bookings set completed_at=completed_at where id=2"),b.query("update bookings set payment_status='paid' where id=2")]);assert.equal(await count(),1);
 console.log('PASS overlapping completion/payment plus repeats: exactly one reward');

 await book(control,4,'second@example.invalid',owner.referral_token);await control.query("update bookings set payment_status='paid' where id=4");assert.equal(await count(),1);await control.query("update bookings set completed_at=now(),status='completed' where id=4");assert.equal(await available(),2);
 await a.query('begin');const next=await book(a,10,owner.email);const after=book(b,11,owner.email);await waitBlocked(b);await a.query('commit');const later=await after;
 assert.equal(next.discount_amount,200);assert.equal(later.discount_amount,200);assert.notEqual(next.referral_reward_id,later.referral_reward_id);assert.equal(await available(),0);
 console.log('PASS two rewards on two overlapping bookings: different credits, 200 kr each');

 await book(control,5,'third@example.invalid',owner.referral_token);await control.query("update bookings set payment_status='paid',completed_at=now(),status='completed' where id=5");
 await a.query('begin');const one=await book(a,12,owner.email);const second=book(b,13,owner.email);await waitBlocked(b);await a.query('commit');const noCredit=await second;
 assert.ok(one.referral_reward_id);assert.equal(noCredit.referral_reward_id,null);assert.equal(await available(),0);
 console.log('PASS one reward contested by two overlapping bookings: only one gets the credit');

 await a.query('begin');const claimed=(await a.query('select claim_referral_emails() rows')).rows[0].rows;
 const skipped=(await b.query('select claim_referral_emails() rows')).rows[0].rows;
 assert.equal(claimed.length,3);assert.equal(skipped.length,0);await a.query('commit');
 console.log('PASS concurrent outbox claims use SKIP LOCKED without duplicate claims');

 await book(control,6,'fourth@example.invalid',owner.referral_token);await control.query("update bookings set payment_status='paid',completed_at=now(),status='completed' where id=6");
 await a.query('begin');const temporary=await book(a,14,owner.email);const retry=book(b,15,owner.email);await waitBlocked(b);await a.query('rollback');const kept=await retry;
 assert.equal(temporary.referral_reward_id,kept.referral_reward_id);assert.equal(await available(),0);
 assert.equal((await control.query('select count(*)::int n from bookings where id=14')).rows[0].n,0);
 console.log('PASS rollback releases a credit to the waiting transaction');
 console.log((await control.query('select version() v')).rows[0].v);
 console.log('7 real PostgreSQL concurrency checks passed. Test cluster will be stopped and removed.');
}finally{
 for(const c of clients)await c.end().catch(()=>{});
 if(started)await cluster.stop();
 await rm(directory,{recursive:true,force:true});
}

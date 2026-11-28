import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
import {workOrderDatabase,adminId,otherId} from './helpers/work-order-db.mjs';
test('ADM-02, ADM-03, MKT-03 and ADM-05 migrations coexist and preserve the legacy booking guard',async()=>{
 const c=await workOrderDatabase();try{
 await c.db.exec(`create table public.booking_blocked_dates(blocked_date date);
 create table public.spring_2027_reservations(id uuid primary key);
 create table public.booking_invitations(id bigint,invitation_type text,booking_date date,status text,expires_at timestamptz,email text,booking_id text,spring_reservation_id uuid);
 create table public.job_application_assignees(label text primary key,user_id uuid);
 insert into public.job_application_assignees(label,user_id) values ('Zacke','${adminId}');`);
 // The hosted project already has ADM-03. Use its SQL instead of hand-built inquiry tables.
 for (const file of [
   '20260801000000_add_booking_capacity_overrides.sql',
   '20260801232000_fix_booking_capacity_override_limit.sql',
   '20261121134254_adm03_inquiries.sql',
   '20261121140600_adm03_conflict_http_status.sql',
   '20261102082305_mkt03_booking_attribution.sql',
   '20261122170729_adm05_capacity_time_model.sql',
   '20261124101509_adm05_automatic_travel.sql',
   '20261128120026_adm07_staff_availability.sql',
   '20261128122507_adm07_staff_shift_duration.sql'
 ]) await c.db.exec(await readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8'));
 assert.equal((await c.rpc('capacity_status')).enabled,false);
 assert.equal((await c.rpc('capacity_status')).bookingOpen,false);
 await c.insert();const before=await c.as(adminId,'aal2',()=>c.rpc('work_order_get',['1']));assert.equal(before.booking.capacity_estimate,null);assert.equal(before.booking.window_groups,null);
 assert.equal(before.booking.customer_name,'TEST Kund');await assert.rejects(()=>c.as(otherId,'aal2',()=>c.rpc('work_order_get',['1'])));
 await assert.rejects(()=>c.db.exec(`insert into bookings(id,booking_date,booking_time,status) values(2,'2027-04-10','11:00','confirmed')`),{code:'23505'});
 await c.db.exec(`insert into booking_capacity_overrides(booking_date,extra_bookings) values('2027-04-10',1);
 insert into bookings(id,booking_date,booking_time,status,customer_source_answer,tracking_consent)
 values(2,'2027-04-10','11:00','confirmed','google',false);`);
 assert.equal((await c.db.query('select customer_source_answer from bookings where id=2')).rows[0].customer_source_answer,'google');
 const old=await c.as(adminId,'aal2',()=>c.rpc('work_order_get',['9']));assert.equal(old.booking.capacity_estimate,null);assert.equal(old.booking.window_groups,null);
 }finally{await c.db.close();}
});

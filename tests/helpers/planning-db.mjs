import {readFile} from 'node:fs/promises';
import {workOrderDatabase,adminId,staffId,otherId} from './work-order-db.mjs';
export {adminId,staffId,otherId};
export async function planningDatabase(){
 const ctx=await workOrderDatabase();
 await ctx.db.exec(await readFile(new URL('../../supabase/migrations/20261128120026_adm07_staff_availability.sql',import.meta.url),'utf8'));
 // The shift fixture uses the production calculator and route table without activating customer booking.
 const capacity=await readFile(new URL('../../supabase/migrations/20261122170729_adm05_capacity_time_model.sql',import.meta.url),'utf8');
 const routes=capacity.slice(capacity.indexOf('create table public.capacity_routes'), capacity.indexOf('create table public.capacity_job_records'));
 const calculator=capacity.slice(capacity.indexOf('create function public.capacity_calculate'), capacity.indexOf('grant execute on function public.capacity_calculate'));
 await ctx.db.exec('alter table public.bookings add column window_groups jsonb, add column capacity_estimate jsonb;'+routes+calculator);
 await ctx.db.exec(await readFile(new URL('../../supabase/migrations/20261128122507_adm07_staff_shift_duration.sql',import.meta.url),'utf8'));
 await ctx.db.exec(`insert into staff_profiles(user_id,display_name,email) values('${otherId}','TEST Annan','other@example.invalid')`);
 const admin=fn=>ctx.as(adminId,'aal2',fn),staff=fn=>ctx.as(staffId,'aal1',fn),other=fn=>ctx.as(otherId,'aal1',fn);
 const today=(await ctx.db.query("select (now() at time zone 'Europe/Stockholm')::date::text as d")).rows[0].d;
 const day=(n)=>new Date(new Date(today+'T12:00:00Z').getTime()+n*86400000).toISOString().slice(0,10);
 const job=async(n=3,time='10:00',minutes=120,people=1)=>(await ctx.db.query("insert into staff_jobs(booking_id,scheduled_start,estimated_minutes,required_staff,status) values(gen_random_uuid()::text,($1::date+$2::time) at time zone 'Europe/Stockholm',$3,$4,'open') returning id",[day(n),time,minutes,people])).rows[0].id;
 return {...ctx,admin,staff,other,today,day,job};
}

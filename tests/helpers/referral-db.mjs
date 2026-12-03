import {readFile} from 'node:fs/promises';
import {workOrderDatabase} from './work-order-db.mjs';
export const referralMigration = new URL('../../supabase/migrations/20261203185805_mkt10_customer_referrals.sql',import.meta.url);
export async function referralDatabase(){
 const c=await workOrderDatabase();
 await c.db.exec(`alter table bookings
 add column created_at timestamptz not null default now(),
 add column completed_at timestamptz,
 add column payment_status text default 'unpaid',
 add column paid_at timestamptz,
 add column stripe_paid_at timestamptz,
 add column discount_code_id bigint,
 add column discount_code text,
 add column discount_amount integer default 0,
 add column rut_deduction numeric,
 add column rut_choice text,
 add column original_price numeric,
 add column customer_price_before_discount numeric,
 add column payment_method text,
 add column rut_form_token text,
 add column rut_status text,
 add column rut_application_status text,
 add column management_token text,
 add column email_confirmation_expires_at timestamptz,
 add column recurrence_weeks smallint,
 add column recurrence_opt_in_at timestamptz,
 add column rebooked_from_booking_id text,
 add column consent_accepted boolean,
 add column utm_source text,add column utm_medium text,add column utm_campaign text,add column utm_content text,add column utm_term text,
 add column attribution_ref text,add column referrer_host text,add column tracking_consent boolean,add column customer_source_answer text,add column landing_page text,
 add column email_confirmed_at timestamptz,add column customer_confirmation_email_sent_at timestamptz,
 add column confirmation_email_sent boolean default false,
 add column confirmation_email_sent_at timestamptz,
 add column payment_email_sent boolean default false;
 insert into customers(display_name,email) values('Befintligt kundkort','card@example.invalid');`);
 await c.db.exec('create table spring_2027_reservations(id uuid primary key)');
 await c.db.exec(await readFile(referralMigration,'utf8'));
 await c.db.exec(await readFile(new URL('../../supabase/migrations/20261203193917_mkt10_both_customers_discount.sql',import.meta.url),'utf8'));
 async function book(id,email,token=null,extra={}){
 const row={id,customer_name:'TEST '+id,email,phone:'0700000000',status:'confirmed',booking_date:'2027-04-10',booking_time:'10:00',price:949,labor_cost_before_rut:1598,material_cost:150,transport_cost:0,rut_deduction:799,price_before_rut:1748,original_price:949,customer_price_before_discount:949,referral_token_input:token,...extra};
 return (await c.db.query(`insert into bookings(${Object.keys(row).join(',')}) values(${Object.keys(row).map((_,i)=>'$'+(i+1)).join(',')}) returning *`,Object.values(row))).rows[0];
 }
 const card=async(email)=>(await c.db.query('select * from customers where email=$1',[email])).rows[0];
 const rewards=async()=>(await c.db.query("select * from referral_rewards where kind='reward' order by created_at,id")).rows;
 const qualify=async(id,order=['completed','paid'])=>{for(const status of order)await c.db.query(status==='completed'?"update bookings set completed_at=now(),status='completed' where id=$1":"update bookings set payment_status='paid' where id=$1",[id]);};
 return {...c,book,card,rewards,qualify};
}

import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
export const adminId='10000000-0000-4000-8000-000000000001',staffId='10000000-0000-4000-8000-000000000002',otherId='10000000-0000-4000-8000-000000000003';
export async function workOrderDatabase(){
 const db=new PGlite();
 await db.exec(`create role anon;create role authenticated;create role service_role;
 create schema auth;create schema private;create schema extensions;create schema storage;
 create function extensions.gen_random_uuid() returns uuid language sql as $$select gen_random_uuid()$$;
 create table auth.users(id uuid primary key,email text);create table auth.mfa_factors(user_id uuid,status text);
 insert into auth.users values('${adminId}','martin@example.invalid'),('${staffId}','staff@example.invalid'),('${otherId}','other@example.invalid');
 insert into auth.mfa_factors values('${adminId}','verified');
 create table public.admin_users(user_id uuid primary key);insert into admin_users values('${adminId}');
 create function auth.uid() returns uuid language sql stable as $$select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid$$;
 create function auth.jwt() returns jsonb language sql stable as $$select nullif(current_setting('request.jwt.claims',true),'')::jsonb$$;
 grant usage on schema public,auth,private to anon,authenticated,service_role;
 create table public.bookings(id bigint primary key,customer_name text,email text,phone text,address text,postal_code text,housing_type text,window_count text,service_scope text,addons text,transport_type text,sea_miles text,coordinates text,booking_date date,booking_time time,price numeric,status text,internal_note text,message text,price_before_rut numeric,labor_cost_before_rut numeric,material_cost numeric,transport_cost numeric,management_token_hash text,management_token_expires_at timestamptz);
 alter table public.bookings enable row level security;
 create table public.customers(id uuid primary key default gen_random_uuid(),display_name text,email text,phone text);
 create unique index customers_normalized_email_idx on public.customers(lower(btrim(email))) where email is not null and btrim(email)<>'';
 create table public.follow_up_tasks(id uuid default gen_random_uuid(),customer_id uuid not null references customers(id),booking_id text,reason text,recommended_action text,due_at timestamptz,idempotency_key text,status text default 'open',completed_at timestamptz,completed_by uuid,assigned_admin_user_id uuid,updated_at timestamptz default now());
 create unique index follow_up_tasks_idempotency_idx on follow_up_tasks(idempotency_key) where idempotency_key is not null;
 create table public.admin_activity_log(actor_user_id uuid,action text,object_type text,object_id text,new_value jsonb);
 create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
 create table storage.objects(bucket_id text,name text);alter table storage.objects enable row level security;grant usage on schema storage to anon,authenticated;grant select,insert,update,delete on storage.objects to authenticated;
 insert into bookings(id,customer_name,email,booking_date,booking_time,status) values(9,'Äldre jobb','old@example.invalid','2025-01-01','10:00','completed');`);
 await db.exec((await readFile(new URL('../../supabase/migrations/20260715020000_finalize_rut_security.sql',import.meta.url),'utf8')).split('-- Do not leave')[0]);
 await db.exec((await readFile(new URL('../../supabase/migrations/20260903000000_add_staff_operations.sql',import.meta.url),'utf8')).replace('create extension if not exists pgcrypto with schema extensions;',''));
 await db.exec("insert into staff_jobs(booking_id,scheduled_start,estimated_minutes,required_staff,status) values('9','2025-01-01T10:00:00Z',180,2,'completed')");
 await db.exec(await readFile(new URL('../../supabase/migrations/20261026093316_adm02_work_orders.sql',import.meta.url),'utf8'));
 await db.exec(`insert into staff_profiles(user_id,display_name,email) values('${staffId}','TEST Personal','staff@example.invalid');`);
 async function as(id,aal,fn,role='authenticated'){
  await db.exec('begin');try{await db.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:id,aal})]);await db.exec(`set local role ${role}`);const result=await fn();await db.exec('commit');return result;}catch(error){await db.exec('rollback');throw error;}
 }
 const rpc=async(name,args=[])=>{const result=await db.query(`select public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) as result`,args);return result.rows[0].result;};
 async function insert(id=1){await db.query(`insert into bookings(id,customer_name,email,phone,address,postal_code,housing_type,window_count,service_scope,addons,booking_date,booking_time,price,status,customer_practical,management_token_hash,management_token_expires_at) values($1,'TEST Kund','test@example.invalid','0700000000','Testvägen 1','18400','En våning','10 fönster totalt','Invändig + utvändig','8 utan spröjs, 2 med spröjs','2027-04-10','10:00',1800,'confirmed','{"opens_inside":"yes","outdoor_water":"unknown","access":"contact_required","home":"yes"}','test-hash',now()+interval '1 day')`,[id]);}
 return {db,as,rpc,insert};
}

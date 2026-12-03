-- MKT-10: both sides receive 200 kr; the referrer's reward still requires
-- the first visit to be completed AND paid. Existing bookings keep their prices.
alter table public.referral_rewards add column kind text not null default 'reward'
 check(kind in ('reward','welcome'));
alter table public.referral_rewards drop constraint referral_rewards_referred_customer_id_key;
alter table public.referral_rewards drop constraint referral_rewards_source_booking_id_key;
alter table public.referral_rewards add constraint referral_rewards_customer_kind_unique unique(referred_customer_id,kind);
alter table public.referral_rewards add constraint referral_rewards_booking_kind_unique unique(source_booking_id,kind);
alter table public.bookings add column referral_discount_kind text check(referral_discount_kind in ('reward','welcome'));

create or replace function private.referral_booking_insert() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare cid uuid; referrer uuid; credit public.referral_rewards; labor numeric; reduction integer; had_customer boolean; uses_rut boolean;
begin
 -- Serialize identity creation (also used by inquiry materialization).
 perform pg_advisory_xact_lock(hashtextextended(coalesce(nullif(lower(btrim(new.email)),''),nullif(btrim(new.phone),''),new.id::text),1));
 select c.id into cid from public.customers c where
 (nullif(btrim(new.email),'') is not null and lower(btrim(c.email))=lower(btrim(new.email))) or
 (nullif(btrim(new.email),'') is null and nullif(btrim(new.phone),'') is not null and c.phone=new.phone)
 order by c.id limit 1;
 had_customer:=cid is not null;
 if cid is null then
  insert into public.customers(display_name,email,phone) values(coalesce(nullif(btrim(new.customer_name),''),'Kund'),nullif(btrim(new.email),''),new.phone) returning id into cid;
 end if;
 -- A card lock serializes reward consumption for this customer.
 perform 1 from public.customers where id=cid for update;
 new.customer_id:=cid;
 new.referred_by_customer_id:=null;
 if not had_customer and coalesce(new.referral_token_input,'') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
  select id into referrer from public.customers where referral_token=new.referral_token_input::uuid and id<>cid;
  new.referred_by_customer_id:=referrer;
 end if;
 -- Each successfully referred new customer receives one welcome credit.
 -- It is consumed in this insert, or retained if a campaign code takes priority.
 if new.referred_by_customer_id is not null then
  insert into public.referral_rewards(customer_id,referred_customer_id,source_booking_id,kind)
  values(cid,cid,new.id::text,'welcome') on conflict do nothing;
 end if;
 new.referral_token_input:=null;
 new.referral_reward_id:=null;
 new.referral_discount_kind:=null;
 -- A supplied campaign code takes precedence; keep the referral credit for later.
 if new.discount_code_id is null and nullif(new.discount_code,'') is null and new.labor_cost_before_rut is not null then
  select * into credit from public.referral_rewards where customer_id=cid and used_booking_id is null order by created_at,id limit 1 for update;
  if found then
   uses_rut:=coalesce(new.rut_deduction,0)>0;
   labor:=new.labor_cost_before_rut/(case when uses_rut then 2 else 1 end);
   reduction:=least(200,greatest(labor-1,0)); -- Existing labor-only discount cap.
   if reduction>0 then
    new.referral_reward_id:=credit.id;
    new.discount_amount:=reduction;
    new.referral_discount_kind:=credit.kind;
    new.discount_code:=case when credit.kind='welcome' then 'VAN200' else 'TIPS200' end;
    new.price:=(new.price::numeric-reduction)::text;
    new.labor_cost_before_rut:=new.labor_cost_before_rut-reduction*(case when uses_rut then 2 else 1 end);
    new.rut_deduction:=greatest(coalesce(new.rut_deduction,0)-case when uses_rut then reduction else 0 end,0);
    new.price_before_rut:=new.price_before_rut-reduction*(case when uses_rut then 2 else 1 end);
    update public.referral_rewards set used_booking_id=new.id::text,used_at=now() where id=credit.id;
   end if;
  end if;
 end if;
 return new;
end $$;

create or replace function public.claim_referral_emails() returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
 with due as(select id from public.referral_rewards where kind='reward' and email_sent_at is null
 and (email_claimed_at is null or email_claimed_at<now()-interval '5 minutes')
 and (email_first_attempt_at is null or email_first_attempt_at>now()-interval '23 hours')
 order by created_at limit 25 for update skip locked),
 claimed as(update public.referral_rewards r set email_claimed_at=now(),email_first_attempt_at=coalesce(email_first_attempt_at,now()) from due where r.id=due.id returning r.*)
 select coalesce(jsonb_agg(to_jsonb(claimed)||jsonb_build_object('email',c.email)), '[]'::jsonb) into result from claimed join public.customers c on c.id=claimed.customer_id;
 return result;
end $$;

-- Quote only; the insert trigger remains authoritative and serializes identity.
-- An empty email gives a conditional first-booking quote for a valid link.
create function public.referral_booking_preview(p_email text,p_referral_token text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare cid uuid; credit_kind text;
begin
 select id into cid from public.customers where lower(btrim(email))=lower(btrim(p_email)) and nullif(btrim(p_email),'') is not null;
 if cid is not null then
  select kind into credit_kind from public.referral_rewards where customer_id=cid and used_booking_id is null order by created_at,id limit 1;
  return jsonb_build_object('amount',case when credit_kind is null then 0 else 200 end,'kind',credit_kind);
 end if;
 if coalesce(p_referral_token,'') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
  if exists(select 1 from public.customers where referral_token=p_referral_token::uuid) then
   return jsonb_build_object('amount',200,'kind','welcome');
  end if;
 end if;
 return jsonb_build_object('amount',0,'kind',null);
end $$;
revoke all on function public.referral_booking_preview(text,text) from public,anon,authenticated;
grant execute on function public.referral_booking_preview(text,text) to service_role;

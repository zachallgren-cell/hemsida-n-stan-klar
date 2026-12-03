-- MKT-10: customer identity follows the existing CRM email / no-email phone rule.
alter table public.customers add column referral_token uuid not null default gen_random_uuid();
create unique index customers_referral_token_idx on public.customers(referral_token);
alter table public.bookings
 add column customer_id uuid references public.customers(id),
 add column referred_by_customer_id uuid references public.customers(id),
 add column referral_token_input text,
 add column referral_reward_id uuid;
create index bookings_customer_idx on public.bookings(customer_id);
create index bookings_referred_by_idx on public.bookings(referred_by_customer_id) where referred_by_customer_id is not null;

create table public.referral_rewards (
 id uuid primary key default gen_random_uuid(),
 customer_id uuid not null references public.customers(id),
 referred_customer_id uuid not null unique references public.customers(id),
 source_booking_id text not null unique,
 amount integer not null default 200 check(amount=200),
 used_booking_id text unique,
 created_at timestamptz not null default now(),
 used_at timestamptz,
 email_sent_at timestamptz,
 email_claimed_at timestamptz,
 email_first_attempt_at timestamptz
);
alter table public.bookings add constraint bookings_referral_reward_fk foreign key(referral_reward_id) references public.referral_rewards(id);
create unique index bookings_referral_reward_idx on public.bookings(referral_reward_id) where referral_reward_id is not null;
create index referral_rewards_available_idx on public.referral_rewards(customer_id,created_at) where used_booking_id is null;
alter table public.referral_rewards enable row level security;
revoke all on public.referral_rewards from public,anon,authenticated;
grant select on public.referral_rewards to authenticated;
grant all on public.referral_rewards to service_role;
create policy "admins read referral rewards" on public.referral_rewards for select to authenticated using(private.is_booking_admin());

-- Keep links stable even when admin updates a card.
create function private.keep_referral_token() returns trigger language plpgsql set search_path=pg_catalog as $$
begin new.referral_token:=old.referral_token;return new;end $$;
revoke all on function private.keep_referral_token() from public,anon,authenticated;
create trigger keep_referral_token before update of referral_token on public.customers for each row execute function private.keep_referral_token();

-- Backfill cards before installing live attribution; old customers are never new referrals.
insert into public.customers(display_name,email,phone)
select distinct on(lower(btrim(b.email))) coalesce(nullif(btrim(b.customer_name),''),'Kund'),btrim(b.email),b.phone
from public.bookings b where nullif(btrim(b.email),'') is not null
order by lower(btrim(b.email)),b.created_at,b.id
on conflict(lower(btrim(email))) where email is not null and btrim(email)<>'' do nothing;
insert into public.customers(display_name,phone)
select distinct on(b.phone) coalesce(nullif(btrim(b.customer_name),''),'Kund'),b.phone
from public.bookings b where nullif(btrim(b.email),'') is null and nullif(btrim(b.phone),'') is not null
and not exists(select 1 from public.customers c where c.phone=b.phone)
order by b.phone,b.created_at,b.id;
update public.bookings b set customer_id=(select c.id from public.customers c where
 (nullif(btrim(b.email),'') is not null and lower(btrim(c.email))=lower(btrim(b.email))) or
 (nullif(btrim(b.email),'') is null and nullif(btrim(b.phone),'') is not null and c.phone=b.phone)
 order by c.id limit 1);

create function private.referral_booking_insert() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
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
 new.referral_token_input:=null;
 new.referral_reward_id:=null;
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
    new.discount_code:='TIPS200';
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
revoke all on function private.referral_booking_insert() from public,anon,authenticated;
create trigger referral_booking_insert before insert on public.bookings for each row execute function private.referral_booking_insert();

create function private.referral_booking_status() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if tg_op='DELETE' then
  -- Matches discard_unconfirmed_booking: only unverified reservations release usage.
  if old.status='awaiting_confirmation' then
   update public.referral_rewards set used_booking_id=null,used_at=null where id=old.referral_reward_id;
  end if;
  return old;
 end if;
 if new.status in ('cancelled','expired') and old.status='awaiting_confirmation' then
  update public.referral_rewards set used_booking_id=null,used_at=null where id=new.referral_reward_id;
  new.referral_reward_id:=null;
 end if;
 if new.referred_by_customer_id is not null and new.referred_by_customer_id<>new.customer_id
 and (new.completed_at is not null or new.status='completed')
 and (new.payment_status='paid' or new.paid_at is not null or new.stripe_paid_at is not null)
 and new.status not in ('cancelled','expired') then
  -- Only the referred customer's first visit can qualify, regardless of update order.
  if not exists(select 1 from public.bookings b where b.customer_id=new.customer_id and b.id<>new.id
    and b.status not in ('cancelled','expired') and (b.created_at,b.id)<(new.created_at,new.id)) then
   insert into public.referral_rewards(customer_id,referred_customer_id,source_booking_id)
   values(new.referred_by_customer_id,new.customer_id,new.id::text) on conflict do nothing;
  end if;
 end if;
 return new;
end $$;
revoke all on function private.referral_booking_status() from public,anon,authenticated;
create trigger referral_booking_status before update on public.bookings for each row execute function private.referral_booking_status();
create trigger referral_booking_delete before delete on public.bookings for each row execute function private.referral_booking_status();

-- Service-only: the Edge handler must verify the management token before calling.
create function public.referral_customer_summary(p_booking_id text) returns jsonb language sql security definer set search_path=pg_catalog,public as $$
select jsonb_build_object('token',c.referral_token,'available',(select count(*) from public.referral_rewards r where r.customer_id=c.id and r.used_booking_id is null))
from public.customers c join public.bookings b on b.customer_id=c.id where b.id::text=p_booking_id
$$;
revoke all on function public.referral_customer_summary(text) from public,anon,authenticated;
grant execute on function public.referral_customer_summary(text) to service_role;

-- Lease + fixed provider key. Stop automatic retries before Resend's 24h key expiry:
-- uncertain deliveries remain visible for manual reconciliation, never auto-duplicated.
create function public.claim_referral_emails() returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
 with due as(select id from public.referral_rewards where email_sent_at is null
 and (email_claimed_at is null or email_claimed_at<now()-interval '5 minutes')
 and (email_first_attempt_at is null or email_first_attempt_at>now()-interval '23 hours')
 order by created_at limit 25 for update skip locked),
 claimed as(update public.referral_rewards r set email_claimed_at=now(),email_first_attempt_at=coalesce(email_first_attempt_at,now()) from due where r.id=due.id returning r.*)
 select coalesce(jsonb_agg(to_jsonb(claimed)||jsonb_build_object('email',c.email)), '[]'::jsonb) into result from claimed join public.customers c on c.id=claimed.customer_id;
 return result;
end $$;
revoke all on function public.claim_referral_emails() from public,anon,authenticated;
grant execute on function public.claim_referral_emails() to service_role;

-- Only the proposed deduction is exposed through the throttled price endpoint.
create function public.referral_price_preview(p_email text) returns integer language sql security definer set search_path=pg_catalog,public as $$
 select case when exists(select 1 from public.customers c join public.referral_rewards r on r.customer_id=c.id where lower(btrim(c.email))=lower(btrim(p_email)) and r.used_booking_id is null) then 200 else 0 end
$$;
revoke all on function public.referral_price_preview(text) from public,anon,authenticated;
grant execute on function public.referral_price_preview(text) to service_role;

-- Season closure routes visitors through spring reservations. Retain the opaque
-- referral independently of optional analytics until the invited booking is made.
alter table public.spring_2027_reservations add column referral_token_input text;

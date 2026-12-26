-- AI by Elo: private episode commerce. Apply to a dedicated Supabase project.
-- Nothing is purchasable until the operator publishes a real private media object.
begin;
create table public.episodes (
  id text primary key check (id ~ '^[a-z0-9][a-z0-9-]{1,79}$'),
  title_fr text not null, title_en text not null,
  description_fr text not null default '', description_en text not null default '',
  duration_seconds integer not null check (duration_seconds > 0),
  poster_url text, preview_url text, free_url text,
  private_key text unique, published boolean not null default false,
  sort_order integer not null default 0,
  check (free_url is null or private_key is null)
);
create table public.products (
  id text primary key check (id ~ '^[a-z0-9][a-z0-9-]{1,79}$'),
  title_fr text not null, title_en text not null,
  price_cents integer not null check (price_cents >= 50),
  currency text not null default 'eur' check (currency = 'eur'),
  episode_ids text[] not null check (cardinality(episode_ids) between 1 and 50),
  active boolean not null default false
);
create table public.commerce_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  request_id uuid not null, product_id text not null references public.products(id),
  amount integer not null check (amount >= 50), currency text not null check (currency = 'eur'),
  episode_ids text[] not null check (cardinality(episode_ids) > 0),
  live_mode boolean not null default false,
  status text not null default 'pending' check (status in ('pending','paid','revoked')),
  stripe_session_id text unique, payment_intent_id text unique,
  created_at timestamptz not null default now(), paid_at timestamptz,
  unique(user_id, request_id)
);
create index commerce_orders_user_status on public.commerce_orders(user_id,live_mode,status);
create table public.commerce_events (
  event_id text primary key, event_type text not null, processed_at timestamptz not null default now()
);
create table public.commerce_revocations (
  payment_intent_id text primary key, live_mode boolean not null, created_at timestamptz not null default now()
);

-- No browser access to table rows, including media keys. Edge function authorizes every action.
alter table public.episodes enable row level security;
alter table public.products enable row level security;
alter table public.commerce_orders enable row level security;
alter table public.commerce_events enable row level security;
alter table public.commerce_revocations enable row level security;
revoke all on public.episodes,public.products,public.commerce_orders,public.commerce_events,public.commerce_revocations from anon,authenticated;
grant all on public.episodes,public.products,public.commerce_orders,public.commerce_events,public.commerce_revocations to service_role;

-- A PRIVATE bucket; never create an anon/authenticated read policy on its objects.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('premium-films','premium-films',false,50000000,array['video/mp4'])
on conflict (id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;

-- Reserve exact server-side price and episode snapshot; a single request is retry-safe.
create function public.reserve_commerce_order(p_user uuid,p_request uuid,p_product text,p_live boolean)
returns public.commerce_orders language plpgsql security definer set search_path='' as $$
declare prod public.products%rowtype; o public.commerce_orders%rowtype; ready_count integer;
begin
  -- Serialize a customer's reservations to avoid simultaneous duplicate idempotency rows.
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select * into o from public.commerce_orders where user_id=p_user and request_id=p_request;
  if found then
    if o.product_id<>p_product or o.live_mode<>p_live then raise exception 'request mismatch'; end if;
    return o;
  end if;
  if (select count(*) from public.commerce_orders where user_id=p_user and created_at>now()-interval '15 minutes')>=10 then raise exception 'rate limit'; end if;
  select * into prod from public.products where id=p_product and active;
  if not found then raise exception 'unavailable product'; end if;
  select count(*) into ready_count
  from public.episodes e join storage.objects f on f.bucket_id='premium-films' and f.name=e.private_key
  where e.id=any(prod.episode_ids) and e.published and e.free_url is null and e.private_key is not null;
  if ready_count<>cardinality(prod.episode_ids) then raise exception 'unavailable media'; end if;
  if not exists (
    select 1 from unnest(prod.episode_ids) as requested(episode_id)
    where not exists (select 1 from public.commerce_orders purchased where purchased.user_id=p_user
      and purchased.live_mode=p_live and purchased.status='paid' and requested.episode_id=any(purchased.episode_ids))
  ) then raise exception 'already purchased'; end if;
  insert into public.commerce_orders(user_id,request_id,product_id,amount,currency,episode_ids,live_mode)
    values(p_user,p_request,prod.id,prod.price_cents,prod.currency,prod.episode_ids,p_live)
    returning * into o;
  return o;
end $$;
revoke all on function public.reserve_commerce_order(uuid,uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.reserve_commerce_order(uuid,uuid,text,boolean) to service_role;

-- A signed and validated Stripe event is applied atomically, exactly once.
create function public.fulfill_commerce_order(p_event text,p_type text,p_order uuid,p_session text,p_intent text,p_amount integer,p_currency text,p_live boolean)
returns text language plpgsql security definer set search_path='' as $$
declare o public.commerce_orders%rowtype; revoked boolean;
begin
  if exists(select 1 from public.commerce_events where event_id=p_event) then return 'duplicate'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_intent,1));
  select * into o from public.commerce_orders where id=p_order for update;
  if not found or o.stripe_session_id is distinct from p_session or o.amount<>p_amount
      or o.currency<>p_currency or o.live_mode<>p_live then raise exception 'payment mismatch'; end if;
  if o.payment_intent_id is not null and o.payment_intent_id<>p_intent then raise exception 'payment intent mismatch'; end if;
  insert into public.commerce_events(event_id,event_type) values(p_event,p_type) on conflict do nothing;
  if not found then return 'duplicate'; end if;
  select exists(select 1 from public.commerce_revocations where payment_intent_id=p_intent and live_mode=p_live) into revoked;
  update public.commerce_orders set payment_intent_id=p_intent,paid_at=coalesce(paid_at,now()),
    status=case when revoked or status='revoked' then 'revoked' else 'paid' end
  where id=p_order;
  return case when revoked or o.status='revoked' then 'revoked' else 'paid' end;
end $$;
revoke all on function public.fulfill_commerce_order(text,text,uuid,text,text,integer,text,boolean) from public,anon,authenticated;
grant execute on function public.fulfill_commerce_order(text,text,uuid,text,text,integer,text,boolean) to service_role;

-- Any refund/dispute revokes this order; another valid purchase can independently grant access.
-- An out-of-order refund is recorded before eventual fulfillment as a tombstone.
create function public.revoke_commerce_order(p_event text,p_type text,p_intent text,p_live boolean)
returns text language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from public.commerce_events where event_id=p_event) then return 'duplicate'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_intent,1));
  insert into public.commerce_events(event_id,event_type) values(p_event,p_type) on conflict do nothing;
  if not found then return 'duplicate'; end if;
  insert into public.commerce_revocations(payment_intent_id,live_mode) values(p_intent,p_live)
    on conflict (payment_intent_id) do nothing;
  update public.commerce_orders set status='revoked' where payment_intent_id=p_intent and live_mode=p_live;
  return 'revoked';
end $$;
revoke all on function public.revoke_commerce_order(text,text,text,boolean) from public,anon,authenticated;
grant execute on function public.revoke_commerce_order(text,text,text,boolean) to service_role;

-- Public pilot cannot be made exclusive retroactively; use it as catalog discovery during tests.
insert into public.episodes(id,title_fr,title_en,description_fr,description_en,duration_seconds,poster_url,free_url,published,sort_order)
values ('la-gouvernante-e01','Épisode 1 — La porte du troisième étage','Episode 1 — The Door on the Third Floor',
'Inès découvre la règle mystérieuse d’une villa de Dubaï.','Inès discovers the mysterious rule of a Dubai villa.',
62,'https://aibyelo.fr/assets/la-gouvernante-e01-poster.jpg','https://aibyelo.fr/assets/la-gouvernante-e01.mp4',true,1);
-- E02 stays hidden and unsaleable until the actual validated master has been uploaded privately.
insert into public.episodes(id,title_fr,title_en,duration_seconds,published,sort_order)
values ('la-gouvernante-e02','Épisode 2','Episode 2',72,false,2);
insert into public.products(id,title_fr,title_en,price_cents,episode_ids,active)
values ('episode-02','Débloquer l’épisode 2','Unlock episode 2',50,array['la-gouvernante-e02'],false);
commit;

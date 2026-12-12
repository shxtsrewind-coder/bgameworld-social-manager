-- DRAFT ONLY: platform-specific delivery records for existing legacy content.
-- This draft intentionally lives outside supabase/migrations/.
--
-- Purpose:
--   * Reference existing public.content rows and their existing Storage objects.
--   * Allow one content item to have independent Instagram and YouTube deliveries.
--   * Keep the existing Facebook publishing_queue and Facebook publisher untouched.
--   * Keep delivery status independent from public.content.status.
--
-- Before promotion to a numbered migration:
--   1. Review against the deployed schema and role model.
--   2. Review the included atomic claim RPCs and lease recovery.
--   3. Test on a disposable Supabase database.
--   4. Verify platform account identity and media eligibility.
--
-- No rows are backfilled and no posts are published by this draft.

begin;

create table if not exists public.content_platform_deliveries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  content_id uuid not null references public.content(id) on delete restrict,
  social_account_id uuid not null references public.social_accounts(id) on delete restrict,

  -- Captions and metadata are destination-specific. Never include URLs in captions.
  caption text null,
  title text null,
  description text null,

  status text not null default 'draft'
    check (status in (
      'draft', 'ready', 'scheduled', 'processing',
      'published', 'failed', 'uncertain', 'cancelled'
    )),
  scheduled_at timestamptz null,
  attempts integer not null default 0 check (attempts >= 0),
  last_attempt_at timestamptz null,
  claim_token uuid null,
  claim_expires_at timestamptz null,

  platform_post_id text null,
  last_error text null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint content_platform_deliveries_unique_target
    unique (content_id, social_account_id),
  constraint content_platform_deliveries_claim_pair
    check (
      (claim_token is null and claim_expires_at is null)
      or (claim_token is not null and claim_expires_at is not null)
    ),
  constraint content_platform_deliveries_processing_claim
    check (status <> 'processing' or claim_token is not null)
);

create index if not exists content_platform_deliveries_due_idx
  on public.content_platform_deliveries (scheduled_at, created_at)
  where status in ('ready', 'scheduled');

create index if not exists content_platform_deliveries_user_content_idx
  on public.content_platform_deliveries (user_id, content_id);

create index if not exists content_platform_deliveries_account_status_idx
  on public.content_platform_deliveries (social_account_id, status, scheduled_at);

comment on table public.content_platform_deliveries is
  'Independent per-platform delivery state for existing legacy content. Does not replace Facebook publishing_queue.';

-- Enforce that the content and destination account belong to the same user,
-- and that only Instagram/YouTube targets use this new pipeline.
create or replace function public.validate_content_platform_delivery()
returns trigger
language plpgsql
set search_path = ''
as $function$
declare
  v_content_user_id uuid;
  v_account_user_id uuid;
  v_platform text;
begin
  select c.user_id into v_content_user_id
  from public.content c
  where c.id = new.content_id;

  select sa.user_id, sa.platform into v_account_user_id, v_platform
  from public.social_accounts sa
  where sa.id = new.social_account_id;

  if v_content_user_id is null or v_content_user_id <> new.user_id then
    raise exception 'Delivery content does not belong to this user';
  end if;

  if v_account_user_id is null or v_account_user_id <> new.user_id then
    raise exception 'Delivery account does not belong to this user';
  end if;

  if v_platform not in ('instagram', 'youtube') then
    raise exception 'This delivery pipeline only accepts Instagram and YouTube accounts';
  end if;

  return new;
end;
$function$;

drop trigger if exists content_platform_deliveries_validate
  on public.content_platform_deliveries;

create trigger content_platform_deliveries_validate
before insert or update of user_id, content_id, social_account_id
on public.content_platform_deliveries
for each row execute function public.validate_content_platform_delivery();

create table if not exists public.content_platform_delivery_history (
  id bigint generated always as identity primary key,
  delivery_id uuid not null
    references public.content_platform_deliveries(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  event text not null,
  details jsonb not null default '{}'::jsonb
    check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now()
);

create index if not exists content_platform_delivery_history_delivery_idx
  on public.content_platform_delivery_history (delivery_id, created_at desc);

alter table public.content_platform_deliveries enable row level security;
alter table public.content_platform_delivery_history enable row level security;

-- Trusted server routes only. No direct browser access to delivery state/history.
revoke all on table public.content_platform_deliveries from anon, authenticated;
revoke all on table public.content_platform_delivery_history from anon, authenticated;
grant select, insert, update, delete on table public.content_platform_deliveries to service_role;
grant select, insert, update, delete on table public.content_platform_delivery_history to service_role;
grant usage, select on sequence public.content_platform_delivery_history_id_seq to service_role;

-- Atomically claim only due, connected Instagram/YouTube deliveries whose
-- original content still has a usable stored media path. This does not require
-- content.status='draft': Facebook may already have published the same item.
create or replace function public.claim_due_content_platform_deliveries(
  p_batch_size integer default 5,
  p_lease_seconds integer default 300
)
returns setof public.content_platform_deliveries
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if p_batch_size < 1 or p_batch_size > 50
     or p_lease_seconds < 30 or p_lease_seconds > 1800 then
    raise exception 'Invalid delivery claim parameters';
  end if;

  return query
  with candidates as (
    select d.id
    from public.content_platform_deliveries d
    join public.content c
      on c.id = d.content_id
     and c.user_id = d.user_id
    join public.social_accounts sa
      on sa.id = d.social_account_id
     and sa.user_id = d.user_id
    where d.status in ('ready', 'scheduled')
      and d.scheduled_at is not null
      and d.scheduled_at <= pg_catalog.now()
      and sa.is_connected = true
      and sa.platform in ('instagram', 'youtube')
      and c.media_path is not null
      and c.media_type in ('image', 'video')
    order by d.scheduled_at asc, d.created_at asc
    for update of d skip locked
    limit p_batch_size
  )
  update public.content_platform_deliveries d
  set status = 'processing',
      attempts = d.attempts + 1,
      last_attempt_at = pg_catalog.now(),
      claim_token = gen_random_uuid(),
      claim_expires_at = pg_catalog.now()
        + pg_catalog.make_interval(secs => p_lease_seconds),
      updated_at = pg_catalog.now()
  from candidates
  where d.id = candidates.id
  returning d.*;
end;
$function$;

-- Expired in-flight attempts become uncertain, never automatically retried:
-- the platform may have accepted an upload before the worker lost its lease.
create or replace function public.recover_expired_content_platform_deliveries()
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_recovered integer := 0;
begin
  with expired as (
    update public.content_platform_deliveries d
    set status = 'uncertain',
        claim_token = null,
        claim_expires_at = null,
        last_error = 'Publishing lease expired; reconcile the platform before retrying.',
        updated_at = pg_catalog.now()
    where d.status = 'processing'
      and d.claim_expires_at < pg_catalog.now()
    returning d.id, d.user_id
  ),
  history_rows as (
    insert into public.content_platform_delivery_history (
      delivery_id, user_id, event, details
    )
    select e.id, e.user_id, 'marked_uncertain',
      '{"reason":"expired_lease"}'::jsonb
    from expired e
    returning id
  )
  select count(*)::integer into v_recovered from expired;

  return v_recovered;
end;
$function$;

revoke all on function public.claim_due_content_platform_deliveries(integer,integer)
  from public, anon, authenticated;
revoke all on function public.recover_expired_content_platform_deliveries()
  from public, anon, authenticated;
grant execute on function public.claim_due_content_platform_deliveries(integer,integer)
  to service_role;
grant execute on function public.recover_expired_content_platform_deliveries()
  to service_role;

commit;

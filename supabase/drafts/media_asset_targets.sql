-- DRAFT ONLY: Per-platform targets for shared media.
-- Keep this outside supabase/migrations/ until the target model and worker
-- integration are reviewed and tested.
--
-- Prerequisites when promoted:
--   * media_assets from supabase/drafts/shared_media_library.sql
--   * social_accounts(user_id, id) unique key from the multi-Page foundation
--
-- Design:
--   * One row represents one intended publication of one shared asset to one
--     connected social account. Reusing an asset creates another target row.
--   * Captions, title/description, schedule and lifecycle are per destination.
--   * Existing publishing_queue and publishing_history remain authoritative
--     for legacy Facebook posts until application integration is completed.
--   * This draft does not insert, update, or delete any existing rows.
--   * Worker claims are leased and fenced by a per-claim UUID.
--   * Expired claims become uncertain, never automatically scheduled again.

begin;

create table if not exists public.media_asset_targets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  constraint media_asset_targets_user_id_id_key unique (user_id, id),
  media_asset_id uuid not null,
  social_account_id uuid not null,
  content_id uuid null references public.content(id) on delete set null,
  title text null,
  description text null,
  caption text null,
  scheduled_at timestamptz null,
  status text not null default 'draft'
    check (status in ('draft', 'ready', 'scheduled', 'processing',
                      'published', 'failed', 'uncertain', 'cancelled')),
  attempts integer not null default 0 check (attempts >= 0),
  last_attempt_at timestamptz null,
  claim_token uuid null,
  claim_expires_at timestamptz null,
  platform_post_id text null,
  last_error text null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint media_asset_targets_user_media_asset_fkey
    foreign key (user_id, media_asset_id)
    references public.media_assets(user_id, id) on delete restrict,

  constraint media_asset_targets_user_social_account_fkey
    foreign key (user_id, social_account_id)
    references public.social_accounts(user_id, id) on delete restrict,

  constraint media_asset_targets_claim_pair_check
    check ((claim_token is null) = (claim_expires_at is null)),

  constraint media_asset_targets_processing_claim_check
    check ((status = 'processing') = (claim_token is not null))
);

comment on table public.media_asset_targets is
  'One platform-specific publication intent per row; multiple rows may reuse the same shared media asset.';
comment on column public.media_asset_targets.caption is
  'Caption for this destination only. It is intentionally independent from other targets using the same media.';
comment on column public.media_asset_targets.content_id is
  'Optional link to the existing platform-specific content row during gradual queue integration.';
comment on column public.media_asset_targets.claim_token is
  'Fencing token for the current worker claim. Every worker state update must match this token.';
comment on column public.media_asset_targets.claim_expires_at is
  'Worker lease expiry. Expiry is a signal for reconciliation, not permission to retry blindly.';

create index if not exists media_asset_targets_user_status_schedule_idx
  on public.media_asset_targets (user_id, status, scheduled_at);

create index if not exists media_asset_targets_account_status_schedule_idx
  on public.media_asset_targets (user_id, social_account_id, status, scheduled_at);

create index if not exists media_asset_targets_media_asset_idx
  on public.media_asset_targets (user_id, media_asset_id, created_at desc);

create index if not exists media_asset_targets_due_idx
  on public.media_asset_targets (scheduled_at, created_at)
  where status = 'scheduled';

create unique index if not exists media_asset_targets_queue_content_unique_idx
  on public.media_asset_targets (content_id)
  where content_id is not null;

-- One audit row per target attempt and lifecycle event.
create table if not exists public.media_asset_target_history (
  id uuid primary key default gen_random_uuid(),
  target_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  social_account_id uuid not null,
  constraint media_asset_target_history_user_target_fkey
    foreign key (user_id, target_id)
    references public.media_asset_targets(user_id, id) on delete restrict,
  constraint media_asset_target_history_user_account_fkey
    foreign key (user_id, social_account_id)
    references public.social_accounts(user_id, id) on delete restrict,
  platform text not null
    check (platform in ('facebook', 'instagram', 'youtube')),
  attempt_number integer not null check (attempt_number > 0),
  event_type text not null
    check (event_type in ('claimed', 'published', 'failed', 'retried', 'uncertain')),
  platform_post_id text null,
  error_message text null,
  created_at timestamptz not null default now(),
  constraint media_asset_target_history_attempt_event_unique
    unique (target_id, attempt_number, event_type)
);

create index if not exists media_asset_target_history_target_created_idx
  on public.media_asset_target_history (target_id, created_at desc);

create index if not exists media_asset_target_history_user_created_idx
  on public.media_asset_target_history (user_id, created_at desc);

alter table public.media_asset_targets enable row level security;
alter table public.media_asset_target_history enable row level security;

-- No client-facing policies or grants. The worker and trusted server routes
-- use the server-only service_role client. RLS remains enabled as defense in depth.
revoke all on table public.media_asset_targets from anon, authenticated;
revoke all on table public.media_asset_target_history from anon, authenticated;
grant select, insert, update on table public.media_asset_targets to service_role;
grant select, insert on public.media_asset_target_history to service_role;

-- Atomically claim due targets. SKIP LOCKED prevents overlapping cron runs
-- from claiming the same row. The returned claim_token fences later updates.
create or replace function public.claim_due_media_asset_targets(
  p_batch_size integer default 5,
  p_lease_minutes integer default 15
)
returns setof public.media_asset_targets
language sql
security invoker
set search_path = ''
as $$
  with due_targets as (
    select t.id
    from public.media_asset_targets as t
    where t.status = 'scheduled'
      and t.scheduled_at <= pg_catalog.now()
      and t.claim_token is null
    order by t.scheduled_at asc, t.created_at asc
    for update of t skip locked
    limit greatest(1, least(coalesce(p_batch_size, 5), 20))
  ),
  claimed_targets as (
    update public.media_asset_targets as t
    set status = 'processing',
        attempts = t.attempts + 1,
        last_attempt_at = pg_catalog.now(),
        claim_token = pg_catalog.gen_random_uuid(),
        claim_expires_at = pg_catalog.now() + pg_catalog.make_interval(
          mins => greatest(5, least(coalesce(p_lease_minutes, 15), 60))
        ),
        updated_at = pg_catalog.now()
    from due_targets as d
    where t.id = d.id
    returning t.*
  ),
  claim_history as (
    insert into public.media_asset_target_history (
      target_id, user_id, social_account_id, platform,
      attempt_number, event_type
    )
    select
      c.id, c.user_id, c.social_account_id, a.platform,
      c.attempts, 'claimed'
    from claimed_targets as c
    join public.social_accounts as a
      on a.id = c.social_account_id
     and a.user_id = c.user_id
    returning id
  )
  select c.*
  from claimed_targets as c;
$$;

-- Extend a live claim during long video uploads. Expired claims cannot be
-- revived; they must be reconciled first.
create or replace function public.renew_media_asset_target_claim(
  p_target_id uuid,
  p_claim_token uuid,
  p_lease_minutes integer default 15
)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  with renewed as (
    update public.media_asset_targets
    set claim_expires_at = pg_catalog.now() + pg_catalog.make_interval(
          mins => greatest(5, least(coalesce(p_lease_minutes, 15), 60))
        ),
        updated_at = pg_catalog.now()
    where id = p_target_id
      and claim_token = p_claim_token
      and status = 'processing'
      and claim_expires_at > pg_catalog.now()
    returning id
  )
  select exists (select 1 from renewed);
$$;

-- Fail closed on expired leases. A worker may have sent a provider request
-- before crashing, so an expired claim is marked uncertain for reconciliation
-- and is never automatically put back into the scheduled queue.
create or replace function public.recover_expired_media_asset_target_claims()
returns integer
language sql
security invoker
set search_path = ''
as $$
  with expired_targets as (
    update public.media_asset_targets as t
    set status = 'uncertain',
        last_error = 'The publishing worker lease expired. Check the destination account before retrying.',
        claim_token = null,
        claim_expires_at = null,
        updated_at = pg_catalog.now()
    where t.status = 'processing'
      and t.claim_expires_at <= pg_catalog.now()
    returning t.id, t.user_id, t.social_account_id, t.attempts
  ),
  recovery_history as (
    insert into public.media_asset_target_history (
      target_id, user_id, social_account_id, platform,
      attempt_number, event_type, error_message
    )
    select
      e.id, e.user_id, e.social_account_id, a.platform,
      e.attempts, 'uncertain',
      'Worker lease expired; provider acceptance must be checked before retrying.'
    from expired_targets as e
    join public.social_accounts as a
      on a.id = e.social_account_id
     and a.user_id = e.user_id
    returning id
  )
  select pg_catalog.count(*)::integer from expired_targets;
$$;

-- Functions are server-worker operations only. PostgreSQL grants EXECUTE to
-- PUBLIC by default, so explicitly revoke it from public API roles.
revoke all on function public.claim_due_media_asset_targets(integer, integer)
  from public, anon, authenticated;
revoke all on function public.renew_media_asset_target_claim(uuid, uuid, integer)
  from public, anon, authenticated;
revoke all on function public.recover_expired_media_asset_target_claims()
  from public, anon, authenticated;

grant execute on function public.claim_due_media_asset_targets(integer, integer)
  to service_role;
grant execute on function public.renew_media_asset_target_claim(uuid, uuid, integer)
  to service_role;
grant execute on function public.recover_expired_media_asset_target_claims()
  to service_role;

commit;

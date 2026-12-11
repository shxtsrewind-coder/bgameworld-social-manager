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
--     connected social account. Reusing an asset for another post creates
--     another target row (including on the same account).
--   * Captions, title/description, schedule and lifecycle are per destination.
--   * Existing publishing_queue and publishing_history remain authoritative
--     for legacy Facebook posts until application integration is completed.
--   * This draft does not insert, update, or delete any existing rows.

begin;

create table if not exists public.media_asset_targets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  media_asset_id uuid not null,
  social_account_id uuid not null,
  content_id uuid null references public.content(id) on delete set null,
  title text null,
  description text null,
  caption text null,
  scheduled_at timestamptz null,
  status text not null default 'draft'
    check (status in ('draft', 'ready', 'scheduled', 'processing',
                      'published', 'failed', 'cancelled')),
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
    references public.social_accounts(user_id, id) on delete restrict
);

comment on table public.media_asset_targets is
  'One platform-specific publication intent per row; multiple rows may reuse the same shared media asset.';
comment on column public.media_asset_targets.caption is
  'Caption for this destination only. It is intentionally independent from other targets using the same media.';
comment on column public.media_asset_targets.content_id is
  'Optional link to the existing platform-specific content row during gradual queue integration.';

create index if not exists media_asset_targets_user_status_schedule_idx
  on public.media_asset_targets (user_id, status, scheduled_at);

create index if not exists media_asset_targets_account_status_schedule_idx
  on public.media_asset_targets (user_id, social_account_id, status, scheduled_at);

create index if not exists media_asset_targets_media_asset_idx
  on public.media_asset_targets (user_id, media_asset_id, created_at desc);

create unique index if not exists media_asset_targets_queue_content_unique_idx
  on public.media_asset_targets (content_id)
  where content_id is not null;

alter table public.media_asset_targets enable row level security;

-- Intentionally no client-facing policies or grants yet. All access must
-- remain through authenticated server routes using the existing permission
-- checks until role-aware RLS policies are reviewed and added.

commit;

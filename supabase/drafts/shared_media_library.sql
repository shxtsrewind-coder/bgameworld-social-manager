-- DRAFT ONLY: Shared media library foundation.
-- This file is intentionally stored outside supabase/migrations/ so it cannot
-- be applied by the normal migration runner yet.
--
-- Safe scope:
--   * Creates a shared media metadata table.
--   * Adds a nullable reference from existing content rows.
--   * Does not move, copy, rename, or delete Storage objects.
--   * Does not backfill or modify existing content/queue/Auto-Pilot rows.
--   * Does not change publishing behavior.
--
-- Before promotion to a numbered migration:
--   1. Confirm the final content ownership model for Facebook, Instagram, YouTube.
--   2. Review the app's existing role model and Data API exposure settings.
--   3. Add explicit RLS policies and grants for the intended UI/server access.
--   4. Test on a disposable database or local Supabase stack.

begin;

create table if not exists public.media_assets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  category_id uuid null references public.content_categories(id) on delete set null,
  storage_bucket text not null default 'bgameworld-media',
  storage_path text not null,
  media_type text not null check (media_type in ('image', 'video')),
  mime_type text null,
  file_size_bytes bigint null check (file_size_bytes is null or file_size_bytes >= 0),
  original_filename text null,
  title text null,
  metadata jsonb not null default '{}'::jsonb
    check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint media_assets_user_storage_object_key
    unique (user_id, storage_bucket, storage_path),
  constraint media_assets_user_id_id_key
    unique (user_id, id)
);

comment on table public.media_assets is
  'Shared original media objects. Platform-specific content and publishing records may reference one asset.';
comment on column public.media_assets.storage_path is
  'Path inside the private Supabase Storage bucket; this row does not own or mutate the Storage object.';
comment on column public.media_assets.metadata is
  'Non-sensitive media metadata only. Never store OAuth tokens or credentials here.';

create index if not exists media_assets_user_created_idx
  on public.media_assets (user_id, created_at desc);

create index if not exists media_assets_user_category_created_idx
  on public.media_assets (user_id, category_id, created_at desc);

alter table public.media_assets enable row level security;

-- Explicitly close browser-role access even on projects with permissive
-- default grants. Trusted server routes may read and manage asset metadata.
revoke all on table public.media_assets from anon, authenticated;
grant select, insert, update on table public.media_assets to service_role;

alter table public.content
  add column if not exists media_asset_id uuid null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'content_user_media_asset_fkey'
      and conrelid = 'public.content'::regclass
  ) then
    alter table public.content
      add constraint content_user_media_asset_fkey
      foreign key (user_id, media_asset_id)
      references public.media_assets (user_id, id)
      on delete restrict;
  end if;
end
$$;

create index if not exists content_user_media_asset_idx
  on public.content (user_id, media_asset_id)
  where media_asset_id is not null;

comment on column public.content.media_asset_id is
  'Optional link to the shared original media asset. Null preserves legacy content behavior.';

commit;

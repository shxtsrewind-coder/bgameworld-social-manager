-- Canonical folder/account Auto-Pilot foundation.
-- Adds configuration and independent delivery history for original content.
-- Does not alter the legacy Facebook publishing_queue or publish any content.

begin;

-- Uploaded media belongs to the user's folder, not to a social account.
alter table public.content
  alter column social_account_id drop not null;

drop policy if exists "Assigned users manage own content" on public.content;
create policy "Assigned users manage own content"
on public.content
for all
to authenticated
using (
  user_id = (select auth.uid())
  and exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid())
      and ur.role = any (array['owner','admin','editor'])
  )
  and (
    social_account_id is null
    or exists (
      select 1 from public.social_accounts sa
      where sa.id = content.social_account_id
        and sa.user_id = (select auth.uid())
        and sa.platform = 'facebook'
    )
  )
)
with check (
  user_id = (select auth.uid())
  and exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid())
      and ur.role = any (array['owner','admin','editor'])
  )
  and (
    social_account_id is null
    or exists (
      select 1 from public.social_accounts sa
      where sa.id = content.social_account_id
        and sa.user_id = (select auth.uid())
        and sa.platform = 'facebook'
    )
  )
);

create table public.folder_account_autopilot_settings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  category_id uuid not null references public.content_categories(id) on delete cascade,
  social_account_id uuid not null references public.social_accounts(id) on delete cascade,
  daily_videos integer not null default 0 check (daily_videos between 0 and 50),
  daily_images integer not null default 0 check (daily_images between 0 and 50),
  posting_time time without time zone not null default '08:00',
  timezone text not null default 'Africa/Lagos',
  enabled boolean not null default false,
  scheduler_lock_token uuid,
  scheduler_lock_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint folder_account_autopilot_settings_target_unique
    unique (user_id, category_id, social_account_id),
  constraint folder_account_autopilot_settings_nonzero_quota
    check (daily_videos + daily_images > 0)
);

create index folder_account_autopilot_settings_enabled_idx
  on public.folder_account_autopilot_settings (enabled, posting_time)
  where enabled = true;

create or replace function public.validate_folder_account_autopilot_setting()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_category_user uuid;
  v_category_name text;
  v_account_user uuid;
  v_platform text;
begin
  select cc.user_id, cc.name into v_category_user, v_category_name
  from public.content_categories cc where cc.id = new.category_id;

  select sa.user_id, sa.platform into v_account_user, v_platform
  from public.social_accounts sa where sa.id = new.social_account_id;

  -- Legacy Mr Bean/Puzzle categories are global rows with NULL user_id.
  -- Permit those shared categories; enforce ownership for user-owned categories.
  if v_category_user is not null and v_category_user <> new.user_id then
    raise exception 'Folder does not belong to this user';
  end if;
  if v_category_user is null and v_category_name not in ('Mr Bean', 'Puzzle') then
    raise exception 'This global folder is not enabled for Auto-Pilot';
  end if;
  if v_account_user is distinct from new.user_id then
    raise exception 'Social account does not belong to this user';
  end if;
  if v_platform is null or v_platform not in ('facebook', 'instagram', 'youtube') then
    raise exception 'Unsupported Auto-Pilot platform: %', v_platform;
  end if;
  if v_platform = 'youtube' and new.daily_images <> 0 then
    raise exception 'YouTube Auto-Pilot supports videos only';
  end if;
  if new.timezone is null or length(trim(new.timezone)) = 0
     or not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = new.timezone) then
    raise exception 'A valid IANA timezone is required';
  end if;
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

create trigger folder_account_autopilot_settings_validate
before insert or update on public.folder_account_autopilot_settings
for each row execute function public.validate_folder_account_autopilot_setting();

create table public.content_platform_deliveries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  content_id uuid not null references public.content(id) on delete restrict,
  category_id uuid not null references public.content_categories(id) on delete restrict,
  social_account_id uuid not null references public.social_accounts(id) on delete restrict,
  scheduled_at timestamptz not null,
  caption text,
  title text,
  description text,
  status text not null default 'scheduled'
    check (status in ('scheduled','processing','published','failed','uncertain','cancelled')),
  rotation_number integer not null default 1 check (rotation_number > 0),
  attempts integer not null default 0 check (attempts >= 0),
  claim_token uuid,
  claim_expires_at timestamptz,
  platform_post_id text,
  last_error text,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint content_platform_deliveries_rotation_unique
    unique (content_id, social_account_id, rotation_number),
  constraint content_platform_deliveries_user_id_id_unique
    unique (user_id, id),
  constraint content_platform_deliveries_account_owner_fk
    foreign key (user_id, social_account_id)
    references public.social_accounts(user_id, id) on delete restrict,
  constraint content_platform_deliveries_claim_pair
    check ((claim_token is null and claim_expires_at is null)
        or (claim_token is not null and claim_expires_at is not null)),
  constraint content_platform_deliveries_processing_claim
    check (status <> 'processing' or claim_token is not null)
);

create index content_platform_deliveries_due_idx
  on public.content_platform_deliveries (scheduled_at, created_at)
  where status = 'scheduled';
create index content_platform_deliveries_account_idx
  on public.content_platform_deliveries (user_id, social_account_id, status);
create index content_platform_deliveries_folder_idx
  on public.content_platform_deliveries (user_id, category_id, social_account_id, rotation_number);

create or replace function public.validate_content_platform_delivery()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_content_user uuid;
  v_content_category uuid;
  v_media_type text;
  v_media_path text;
  v_account_user uuid;
  v_platform text;
begin
  select c.user_id, c.category_id, c.media_type, c.media_path
    into v_content_user, v_content_category, v_media_type, v_media_path
  from public.content c where c.id = new.content_id;

  select sa.user_id, sa.platform into v_account_user, v_platform
  from public.social_accounts sa where sa.id = new.social_account_id;

  if v_content_user is distinct from new.user_id
     or v_content_category is distinct from new.category_id then
    raise exception 'Delivery content/folder does not match its user and category';
  end if;
  if v_account_user is distinct from new.user_id then
    raise exception 'Destination account does not belong to this user';
  end if;
  if v_platform is null or v_platform not in ('facebook','instagram','youtube') then
    raise exception 'Unsupported delivery platform';
  end if;
  if v_media_path is null or length(trim(v_media_path)) = 0 then
    raise exception 'Content has no stored media path';
  end if;
  if v_media_type not in ('image','video') then
    raise exception 'Only image and video media are supported in this rollout';
  end if;
  if v_platform = 'youtube' and v_media_type <> 'video' then
    raise exception 'YouTube deliveries must be videos';
  end if;
  if not exists (
    select 1 from public.folder_account_autopilot_settings s
    where s.user_id = new.user_id
      and s.category_id = new.category_id
      and s.social_account_id = new.social_account_id
  ) then
    raise exception 'Folder/account Auto-Pilot settings must exist before scheduling';
  end if;
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

create trigger content_platform_deliveries_validate
before insert or update of user_id, content_id, category_id, social_account_id
on public.content_platform_deliveries
for each row execute function public.validate_content_platform_delivery();

create table public.content_platform_delivery_history (
  id bigint generated always as identity primary key,
  delivery_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  constraint content_platform_delivery_history_owner_fk
    foreign key (user_id, delivery_id)
    references public.content_platform_deliveries(user_id, id) on delete cascade,
  event text not null check (event in ('claimed','published','failed','marked_uncertain','retry_scheduled','cancelled')),
  attempt_number integer not null default 0 check (attempt_number >= 0),
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now()
);
create index content_platform_delivery_history_delivery_idx
  on public.content_platform_delivery_history (delivery_id, created_at desc);

alter table public.folder_account_autopilot_settings enable row level security;
alter table public.content_platform_deliveries enable row level security;
alter table public.content_platform_delivery_history enable row level security;

revoke all on public.folder_account_autopilot_settings from anon, authenticated;
revoke all on public.content_platform_deliveries from anon, authenticated;
revoke all on public.content_platform_delivery_history from anon, authenticated;
grant select, insert, update, delete on public.folder_account_autopilot_settings to service_role;
grant select, insert, update, delete on public.content_platform_deliveries to service_role;
grant select, insert on public.content_platform_delivery_history to service_role;
grant usage, select on sequence public.content_platform_delivery_history_id_seq to service_role;

create or replace function public.claim_due_content_platform_deliveries(
  p_batch_size integer default 5,
  p_lease_seconds integer default 300
)
returns setof public.content_platform_deliveries
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_batch_size < 1 or p_batch_size > 50
     or p_lease_seconds < 30 or p_lease_seconds > 1800 then
    raise exception 'Invalid delivery claim parameters';
  end if;

  return query
  with candidates as (
    select d.id
    from public.content_platform_deliveries d
    join public.content c on c.id = d.content_id and c.user_id = d.user_id
    join public.social_accounts sa on sa.id = d.social_account_id and sa.user_id = d.user_id
    join public.folder_account_autopilot_settings s
      on s.user_id = d.user_id
     and s.category_id = d.category_id
     and s.social_account_id = d.social_account_id
     and s.enabled = true
    where d.status = 'scheduled'
      and d.scheduled_at <= pg_catalog.now()
      and sa.is_connected = true
      and c.media_path is not null
      and c.status <> 'archived'
      and (
        (sa.platform in ('facebook','instagram') and c.media_type in ('image','video'))
        or (sa.platform = 'youtube' and c.media_type = 'video')
      )
    order by d.scheduled_at, d.created_at
    for update of d skip locked
    limit p_batch_size
  ),
  claimed as (
    update public.content_platform_deliveries d
    set status = 'processing',
        attempts = d.attempts + 1,
        claim_token = gen_random_uuid(),
        claim_expires_at = pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds),
        updated_at = pg_catalog.now()
    from candidates c
    where d.id = c.id
    returning d.*
  ),
  logged as (
    insert into public.content_platform_delivery_history
      (delivery_id, user_id, event, attempt_number, details)
    select id, user_id, 'claimed', attempts, '{}'::jsonb from claimed
    returning delivery_id
  )
  select claimed.* from claimed;
end;
$$;

create or replace function public.recover_expired_content_platform_deliveries()
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  with expired as (
    update public.content_platform_deliveries d
    set status = 'uncertain',
        claim_token = null,
        claim_expires_at = null,
        last_error = 'Publishing lease expired; reconcile platform state before retrying.',
        updated_at = pg_catalog.now()
    where d.status = 'processing' and d.claim_expires_at < pg_catalog.now()
    returning d.id, d.user_id, d.attempts
  )
  insert into public.content_platform_delivery_history
    (delivery_id, user_id, event, attempt_number, details)
  select id, user_id, 'marked_uncertain', attempts,
         '{"reason":"expired_lease"}'::jsonb
  from expired;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;


-- A per-setting expiring lease prevents overlapping cron invocations from
-- selecting the same content before delivery rows have been inserted.
create or replace function public.acquire_folder_autopilot_scheduler_lock(
  p_setting_id uuid,
  p_token uuid,
  p_lease_seconds integer default 240
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_updated integer;
begin
  if p_lease_seconds < 30 or p_lease_seconds > 900 then
    raise exception 'Invalid scheduler lock lease';
  end if;
  update public.folder_account_autopilot_settings
  set scheduler_lock_token = p_token,
      scheduler_lock_expires_at = pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds)
  where id = p_setting_id and enabled = true
    and (scheduler_lock_token is null or scheduler_lock_expires_at < pg_catalog.now());
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

create or replace function public.renew_folder_autopilot_scheduler_lock(
  p_setting_id uuid,
  p_token uuid,
  p_lease_seconds integer default 240
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_updated integer;
begin
  if p_lease_seconds < 30 or p_lease_seconds > 900 then
    raise exception 'Invalid scheduler lock lease';
  end if;
  update public.folder_account_autopilot_settings
  set scheduler_lock_expires_at = pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds)
  where id = p_setting_id
    and enabled = true
    and scheduler_lock_token = p_token
    and scheduler_lock_expires_at > pg_catalog.now();
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

create or replace function public.release_folder_autopilot_scheduler_lock(
  p_setting_id uuid,
  p_token uuid
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_updated integer;
begin
  update public.folder_account_autopilot_settings
  set scheduler_lock_token = null,
      scheduler_lock_expires_at = null
  where id = p_setting_id and scheduler_lock_token = p_token;
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

revoke all on function public.acquire_folder_autopilot_scheduler_lock(uuid,uuid,integer) from public, anon, authenticated;
revoke all on function public.release_folder_autopilot_scheduler_lock(uuid,uuid) from public, anon, authenticated;
revoke all on function public.renew_folder_autopilot_scheduler_lock(uuid,uuid,integer) from public, anon, authenticated;
grant execute on function public.acquire_folder_autopilot_scheduler_lock(uuid,uuid,integer) to service_role;
grant execute on function public.release_folder_autopilot_scheduler_lock(uuid,uuid) to service_role;
grant execute on function public.renew_folder_autopilot_scheduler_lock(uuid,uuid,integer) to service_role;

revoke all on function public.claim_due_content_platform_deliveries(integer,integer) from public, anon, authenticated;
revoke all on function public.recover_expired_content_platform_deliveries() from public, anon, authenticated;
grant execute on function public.claim_due_content_platform_deliveries(integer,integer) to service_role;
grant execute on function public.recover_expired_content_platform_deliveries() to service_role;


-- Unify newly uploaded shared-media folders with the existing content-category
-- scheduler. Folder IDs are reused as category IDs; media bytes stay in Storage.
insert into public.content_categories (id, user_id, name)
select mf.id, mf.user_id, mf.name
from public.media_folders mf
on conflict (id) do nothing;

update public.media_assets
set category_id = folder_id
where folder_id is not null
  and category_id is distinct from folder_id;

create unique index if not exists content_media_asset_id_unique
  on public.content (media_asset_id)
  where media_asset_id is not null;

create or replace function public.sync_media_folder_to_content_category()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  insert into public.content_categories (id, user_id, name)
  values (new.id, new.user_id, new.name)
  on conflict (id) do update
    set user_id = excluded.user_id, name = excluded.name;
  return new;
end;
$function$;

drop trigger if exists media_folders_sync_content_category on public.media_folders;
create trigger media_folders_sync_content_category
after insert or update of name, user_id on public.media_folders
for each row execute function public.sync_media_folder_to_content_category();

revoke all on function public.sync_media_folder_to_content_category() from public, anon, authenticated;

create or replace function public.prepare_shared_media_asset_category()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.folder_id is not null then
    if not exists (
      select 1 from public.content_categories cc
      where cc.id = new.folder_id and cc.user_id = new.user_id
    ) then
      raise exception 'Shared media folder has no matching content category';
    end if;
    new.category_id := new.folder_id;
  else
    new.category_id := null;
  end if;
  return new;
end;
$function$;

create or replace function public.sync_shared_media_asset_to_content()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.folder_id is not null then
    insert into public.content (
      user_id, category_id, title, media_type, media_path,
      source_filename, status, social_account_id, media_asset_id
    ) values (
      new.user_id, new.folder_id,
      coalesce(nullif(new.title, ''), nullif(new.original_filename, ''), 'Untitled media'),
      new.media_type, new.storage_path,
      new.original_filename, 'ready', null, new.id
    )
    on conflict (media_asset_id) where media_asset_id is not null
    do update set
      category_id = excluded.category_id,
      title = excluded.title,
      media_type = excluded.media_type,
      media_path = excluded.media_path,
      source_filename = excluded.source_filename,
      status = case when public.content.status = 'archived' then 'ready' else public.content.status end,
      updated_at = pg_catalog.now();
  else
    update public.content set category_id = null, updated_at = pg_catalog.now()
    where media_asset_id = new.id and user_id = new.user_id;
  end if;
  return new;
end;
$function$;

drop trigger if exists media_assets_prepare_category on public.media_assets;
create trigger media_assets_prepare_category
before insert or update of folder_id, user_id on public.media_assets
for each row execute function public.prepare_shared_media_asset_category();

drop trigger if exists media_assets_sync_content on public.media_assets;
create trigger media_assets_sync_content
after insert or update of folder_id, category_id, title, media_type, storage_path, original_filename
on public.media_assets
for each row execute function public.sync_shared_media_asset_to_content();

revoke all on function public.prepare_shared_media_asset_category() from public, anon, authenticated;
revoke all on function public.sync_shared_media_asset_to_content() from public, anon, authenticated;

-- Backfill content metadata for existing uploaded assets without copying files.
update public.media_assets
set category_id = folder_id
where folder_id is not null;

-- Register existing shared uploads in the same scheduler source as legacy content.
insert into public.content (
  user_id, category_id, title, media_type, media_path,
  source_filename, status, social_account_id, media_asset_id
)
select
  a.user_id, a.folder_id,
  coalesce(nullif(a.title, ''), nullif(a.original_filename, ''), 'Untitled media'),
  a.media_type, a.storage_path, a.original_filename, 'ready', null, a.id
from public.media_assets a
where a.folder_id is not null
on conflict (media_asset_id) where media_asset_id is not null
do update set
  category_id = excluded.category_id,
  title = excluded.title,
  media_type = excluded.media_type,
  media_path = excluded.media_path,
  source_filename = excluded.source_filename,
  status = case when public.content.status = 'archived' then 'ready' else public.content.status end,
  updated_at = pg_catalog.now();

revoke all on function public.sync_shared_media_asset_to_content() from public, anon, authenticated;

commit;

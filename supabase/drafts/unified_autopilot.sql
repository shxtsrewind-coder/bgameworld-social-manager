-- DRAFT ONLY: unified folder-based Auto-Pilot.
-- Review and approve before applying to the live BGameWorld Supabase project.
-- This does not modify legacy content, publishing_queue, or Facebook Auto-Pilot.

begin;

create table if not exists public.media_folders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  parent_id uuid null,
  name text not null check (length(trim(name)) between 1 and 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint media_folders_user_id_id_key unique (user_id, id),
  constraint media_folders_parent_fkey foreign key (user_id, parent_id)
    references public.media_folders(user_id, id) on delete cascade,
  constraint media_folders_not_self check (parent_id is null or parent_id <> id)
);

create unique index if not exists media_folders_sibling_name_unique
  on public.media_folders(user_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));
create index if not exists media_folders_user_parent_idx
  on public.media_folders(user_id, parent_id);

alter table public.media_assets add column if not exists folder_id uuid null;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'media_assets_user_folder_fkey' and conrelid = 'public.media_assets'::regclass) then
    alter table public.media_assets add constraint media_assets_user_folder_fkey
      foreign key (user_id, folder_id) references public.media_folders(user_id, id) on delete set null;
  end if;
end $$;
create index if not exists media_assets_user_folder_created_idx
  on public.media_assets(user_id, folder_id, created_at desc);

create table if not exists public.media_folder_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  folder_id uuid not null,
  social_account_id uuid not null,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint media_folder_accounts_user_folder_fkey foreign key(user_id, folder_id)
    references public.media_folders(user_id, id) on delete cascade,
  constraint media_folder_accounts_user_account_fkey foreign key(user_id, social_account_id)
    references public.social_accounts(user_id, id) on delete cascade,
  constraint media_folder_accounts_unique unique(folder_id, social_account_id)
);
create index if not exists media_folder_accounts_user_folder_idx
  on public.media_folder_accounts(user_id, folder_id, enabled);

create table if not exists public.media_asset_targets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  constraint media_asset_targets_user_id_id_key unique(user_id, id),
  media_asset_id uuid not null,
  social_account_id uuid not null,
  title text null,
  description text null,
  caption text null,
  scheduled_at timestamptz null default now(),
  status text not null default 'scheduled'
    check(status in ('draft','scheduled','processing','published','failed','uncertain','cancelled')),
  attempts integer not null default 0 check(attempts >= 0),
  last_attempt_at timestamptz null,
  claim_token uuid null,
  claim_expires_at timestamptz null,
  platform_post_id text null,
  last_error text null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint media_asset_targets_user_asset_fkey foreign key(user_id, media_asset_id)
    references public.media_assets(user_id, id) on delete restrict,
  constraint media_asset_targets_user_account_fkey foreign key(user_id, social_account_id)
    references public.social_accounts(user_id, id) on delete restrict,
  constraint media_asset_targets_claim_pair check((claim_token is null) = (claim_expires_at is null)),
  constraint media_asset_targets_processing_claim check((status = 'processing') = (claim_token is not null)),
  constraint media_asset_targets_asset_account_unique unique(media_asset_id, social_account_id)
);

create table if not exists public.media_asset_target_history (
  id uuid primary key default gen_random_uuid(),
  target_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  social_account_id uuid not null,
  platform text not null check(platform in ('facebook','instagram','youtube')),
  attempt_number integer not null check(attempt_number > 0),
  event_type text not null check(event_type in ('claimed','published','failed','uncertain')),
  platform_post_id text null,
  error_message text null,
  created_at timestamptz not null default now(),
  constraint media_asset_target_history_user_target_fkey foreign key(user_id,target_id)
    references public.media_asset_targets(user_id,id) on delete restrict,
  constraint media_asset_target_history_user_account_fkey foreign key(user_id,social_account_id)
    references public.social_accounts(user_id,id) on delete restrict,
  constraint media_asset_target_history_event_unique unique(target_id,attempt_number,event_type)
);

create index if not exists media_asset_targets_due_idx
  on public.media_asset_targets(scheduled_at,created_at) where status='scheduled';
create index if not exists media_asset_targets_user_status_idx
  on public.media_asset_targets(user_id,status,scheduled_at);
create index if not exists media_asset_target_history_target_idx
  on public.media_asset_target_history(target_id,created_at desc);

alter table public.media_folders enable row level security;
alter table public.media_folder_accounts enable row level security;
alter table public.media_asset_targets enable row level security;
alter table public.media_asset_target_history enable row level security;

revoke all on public.media_folders, public.media_folder_accounts,
  public.media_asset_targets, public.media_asset_target_history from anon, authenticated;
grant select, insert, update, delete on public.media_folders to service_role;
grant select, insert, update, delete on public.media_folder_accounts to service_role;
grant select, insert, update on public.media_asset_targets to service_role;
grant select, insert on public.media_asset_target_history to service_role;

create or replace function public.claim_due_media_asset_targets(
  p_batch_size integer default 5,
  p_lease_minutes integer default 15
) returns setof public.media_asset_targets
language sql security invoker set search_path = ''
as $$
  with due as (
    select t.id from public.media_asset_targets t
    where t.status='scheduled' and t.scheduled_at <= pg_catalog.now()
      and t.claim_token is null
    order by t.scheduled_at,t.created_at
    for update skip locked
    limit greatest(1,least(coalesce(p_batch_size,5),20))
  ), claimed as (
    update public.media_asset_targets t
    set status='processing', attempts=t.attempts+1,
      last_attempt_at=pg_catalog.now(), claim_token=pg_catalog.gen_random_uuid(),
      claim_expires_at=pg_catalog.now()+pg_catalog.make_interval(mins=>greatest(5,least(coalesce(p_lease_minutes,15),60))),
      updated_at=pg_catalog.now()
    from due where t.id=due.id returning t.*
  ), history as (
    insert into public.media_asset_target_history(target_id,user_id,social_account_id,platform,attempt_number,event_type)
    select c.id,c.user_id,c.social_account_id,a.platform,c.attempts,'claimed'
    from claimed c join public.social_accounts a on a.id=c.social_account_id and a.user_id=c.user_id
    returning id
  )
  select * from claimed;
$$;

create or replace function public.finish_media_asset_target(
  p_target_id uuid,
  p_claim_token uuid,
  p_status text,
  p_platform_post_id text default null,
  p_error text default null
) returns boolean
language plpgsql security invoker set search_path = ''
as $$
declare changed integer;
begin
  if p_status not in ('published','failed','uncertain') then
    raise exception 'Invalid target result status';
  end if;
  update public.media_asset_targets
  set status=p_status, platform_post_id=p_platform_post_id,
      last_error=left(p_error,2000), published_at=case when p_status='published' then pg_catalog.now() else null end,
      claim_token=null, claim_expires_at=null, updated_at=pg_catalog.now()
  where id=p_target_id and claim_token=p_claim_token and status='processing';
  get diagnostics changed = row_count;
  if changed = 1 then
    insert into public.media_asset_target_history(target_id,user_id,social_account_id,platform,attempt_number,event_type,platform_post_id,error_message)
    select t.id,t.user_id,t.social_account_id,a.platform,t.attempts,p_status,p_platform_post_id,left(p_error,2000)
    from public.media_asset_targets t join public.social_accounts a
      on a.id=t.social_account_id and a.user_id=t.user_id where t.id=p_target_id;
  end if;
  return changed=1;
end;
$$;

create or replace function public.recover_expired_media_asset_target_claims()
returns integer language sql security invoker set search_path = ''
as $$
  with expired as (
    update public.media_asset_targets
    set status='uncertain',
      last_error='Worker lease expired; check the destination account before retrying.',
      claim_token=null,claim_expires_at=null,updated_at=pg_catalog.now()
    where status='processing' and claim_expires_at <= pg_catalog.now()
    returning id,user_id,social_account_id,attempts
  ), history as (
    insert into public.media_asset_target_history(target_id,user_id,social_account_id,platform,attempt_number,event_type,error_message)
    select e.id,e.user_id,e.social_account_id,a.platform,e.attempts,'uncertain',
      'Worker lease expired; provider acceptance must be reconciled before retrying.'
    from expired e join public.social_accounts a on a.id=e.social_account_id and a.user_id=e.user_id
    returning id
  )
  select count(*)::integer from expired;
$$;

revoke all on function public.claim_due_media_asset_targets(integer,integer) from public,anon,authenticated;
revoke all on function public.finish_media_asset_target(uuid,uuid,text,text,text) from public,anon,authenticated;
revoke all on function public.recover_expired_media_asset_target_claims() from public,anon,authenticated;
grant execute on function public.claim_due_media_asset_targets(integer,integer) to service_role;
grant execute on function public.finish_media_asset_target(uuid,uuid,text,text,text) to service_role;
grant execute on function public.recover_expired_media_asset_target_claims() to service_role;

commit;

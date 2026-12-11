-- Multi-Page security and Auto-Pilot RPCs.
-- Apply only after the application code is updated to pass social_account_id.
-- This migration is intentionally not applied to the live Supabase project.

begin;

-- Enforce that an account reference belongs to the same user as each row.
alter table public.social_accounts
  add constraint social_accounts_user_id_id_key unique (user_id, id);

alter table public.content
  add constraint content_user_social_account_fkey
  foreign key (user_id, social_account_id)
  references public.social_accounts (user_id, id) on delete restrict;

alter table public.auto_pilot_settings
  add constraint auto_pilot_settings_user_social_account_fkey
  foreign key (user_id, social_account_id)
  references public.social_accounts (user_id, id) on delete restrict;

alter table public.auto_pilot_category_settings
  add constraint auto_pilot_category_settings_user_social_account_fkey
  foreign key (user_id, social_account_id)
  references public.social_accounts (user_id, id) on delete restrict;

alter table public.auto_pilot_generation_locks
  add constraint auto_pilot_generation_locks_user_social_account_fkey
  foreign key (user_id, social_account_id)
  references public.social_accounts (user_id, id) on delete restrict;

-- Keep existing role permissions, and additionally require the selected Page
-- to belong to the same user as the row.
drop policy if exists "Assigned users manage own content" on public.content;
create policy "Assigned users manage own content"
on public.content for all to authenticated
using (
  user_id = (select auth.uid())
  and exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid())
      and ur.role = any (array['owner','admin','editor'])
  )
  and exists (
    select 1 from public.social_accounts sa
    where sa.id = social_account_id
      and sa.user_id = user_id
      and sa.platform = 'facebook'
  )
)
with check (
  user_id = (select auth.uid())
  and exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid())
      and ur.role = any (array['owner','admin','editor'])
  )
  and exists (
    select 1 from public.social_accounts sa
    where sa.id = social_account_id
      and sa.user_id = user_id
      and sa.platform = 'facebook'
  )
);

drop policy if exists "Admins manage own auto-pilot settings" on public.auto_pilot_settings;
create policy "Admins manage own auto-pilot settings"
on public.auto_pilot_settings for all to authenticated
using (
  user_id = (select auth.uid())
  and exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid())
      and ur.role = any (array['owner','admin'])
  )
  and exists (
    select 1 from public.social_accounts sa
    where sa.id = social_account_id
      and sa.user_id = user_id
      and sa.platform = 'facebook'
  )
)
with check (
  user_id = (select auth.uid())
  and exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid())
      and ur.role = any (array['owner','admin'])
  )
  and exists (
    select 1 from public.social_accounts sa
    where sa.id = social_account_id
      and sa.user_id = user_id
      and sa.platform = 'facebook'
  )
);

drop policy if exists "Admins manage own auto-pilot category settings" on public.auto_pilot_category_settings;
create policy "Admins manage own auto-pilot category settings"
on public.auto_pilot_category_settings for all to authenticated
using (
  user_id = (select auth.uid())
  and exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid())
      and ur.role = any (array['owner','admin'])
  )
  and exists (
    select 1 from public.social_accounts sa
    where sa.id = social_account_id
      and sa.user_id = user_id
      and sa.platform = 'facebook'
  )
)
with check (
  user_id = (select auth.uid())
  and exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid())
      and ur.role = any (array['owner','admin'])
  )
  and exists (
    select 1 from public.social_accounts sa
    where sa.id = social_account_id
      and sa.user_id = user_id
      and sa.platform = 'facebook'
  )
);

-- Remove the previous Page-agnostic save signature.
drop function if exists public.save_auto_pilot_settings(boolean,time,time,jsonb);

-- Page-specific settings save. Category IDs must be global or owned by this user.
create or replace function public.save_auto_pilot_settings(
  p_social_account_id uuid,
  p_enabled boolean,
  p_posting_start_time time,
  p_posting_end_time time,
  p_category_settings jsonb
) returns void
language plpgsql
set search_path = ''
as $function$
declare
  v_user_id uuid := auth.uid();
  v_item record;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  if not exists (
    select 1 from public.user_roles ur
    where ur.user_id = v_user_id and ur.role = any (array['owner','admin'])
  ) then
    raise exception 'Permission denied';
  end if;

  if not exists (
    select 1 from public.social_accounts sa
    where sa.id = p_social_account_id
      and sa.user_id = v_user_id
      and sa.platform = 'facebook'
  ) then
    raise exception 'Facebook Page not found for this user';
  end if;

  if p_enabled is null or p_posting_start_time is null
     or p_posting_end_time is null
     or p_posting_start_time >= p_posting_end_time
     or jsonb_typeof(p_category_settings) <> 'array' then
    raise exception 'Invalid Auto-Pilot settings';
  end if;

  insert into public.auto_pilot_settings (
    user_id, social_account_id, enabled, timezone,
    posting_start_time, posting_end_time, updated_at
  ) values (
    v_user_id, p_social_account_id, p_enabled, 'Africa/Lagos',
    p_posting_start_time, p_posting_end_time, pg_catalog.now()
  )
  on conflict (user_id, social_account_id) do update
  set enabled = excluded.enabled,
      posting_start_time = excluded.posting_start_time,
      posting_end_time = excluded.posting_end_time,
      updated_at = excluded.updated_at;

  for v_item in
    select * from pg_catalog.jsonb_to_recordset(p_category_settings)
      as x(category_id uuid, posts_per_day integer, enabled boolean)
  loop
    if v_item.category_id is null or v_item.posts_per_day is null
       or v_item.posts_per_day < 0 or v_item.posts_per_day > 50
       or v_item.enabled is null then
      raise exception 'Invalid category setting';
    end if;

    if not exists (
      select 1 from public.content_categories c
      where c.id = v_item.category_id
        and (c.user_id is null or c.user_id = v_user_id)
    ) then
      raise exception 'Invalid content category';
    end if;

    insert into public.auto_pilot_category_settings (
      user_id, social_account_id, category_id,
      posts_per_day, enabled, updated_at
    ) values (
      v_user_id, p_social_account_id, v_item.category_id,
      v_item.posts_per_day, v_item.enabled, pg_catalog.now()
    )
    on conflict (user_id, social_account_id, category_id) do update
    set posts_per_day = excluded.posts_per_day,
        enabled = excluded.enabled,
        updated_at = excluded.updated_at;
  end loop;
end;
$function$;

-- Remove old Page-agnostic lock RPC signatures so callers cannot accidentally
-- acquire or renew a lease shared by multiple Pages.
drop function if exists public.try_acquire_auto_pilot_generation_lock(uuid,date,integer,uuid);
drop function if exists public.heartbeat_auto_pilot_generation_lock(uuid,date,uuid,integer);
drop function if exists public.finish_auto_pilot_generation_lock(uuid,date,text,uuid);

create function public.try_acquire_auto_pilot_generation_lock(
  p_user_id uuid, p_social_account_id uuid, p_generation_date date,
  p_lock_minutes integer, p_lease_token uuid
) returns boolean
language plpgsql security definer set search_path = ''
as $function$
declare
  v_acquired boolean := false;
begin
  if p_lock_minutes < 1 or p_lock_minutes > 120 or p_lease_token is null then
    raise exception 'Invalid generation lock parameters';
  end if;
  if not exists (
    select 1 from public.social_accounts sa
    where sa.id = p_social_account_id and sa.user_id = p_user_id
      and sa.platform = 'facebook'
  ) then
    raise exception 'Facebook Page does not belong to user';
  end if;

  insert into public.auto_pilot_generation_locks (
    user_id, social_account_id, generation_date, status,
    locked_until, lease_token, updated_at
  ) values (
    p_user_id, p_social_account_id, p_generation_date, 'processing',
    pg_catalog.now() + pg_catalog.make_interval(mins => p_lock_minutes),
    p_lease_token, pg_catalog.now()
  )
  on conflict (user_id, social_account_id, generation_date) do update
  set status = 'processing',
      locked_until = pg_catalog.now() + pg_catalog.make_interval(mins => p_lock_minutes),
      lease_token = excluded.lease_token,
      updated_at = pg_catalog.now()
  where public.auto_pilot_generation_locks.status = 'failed'
     or (public.auto_pilot_generation_locks.status = 'processing'
         and public.auto_pilot_generation_locks.locked_until < pg_catalog.now())
  returning true into v_acquired;

  return coalesce(v_acquired, false);
end;
$function$;

create function public.heartbeat_auto_pilot_generation_lock(
  p_user_id uuid, p_social_account_id uuid, p_generation_date date,
  p_lease_token uuid, p_lock_minutes integer
) returns boolean
language plpgsql security definer set search_path = ''
as $function$
declare
  v_updated boolean := false;
begin
  if p_lock_minutes < 1 or p_lock_minutes > 120 then
    raise exception 'Lock duration must be between 1 and 120 minutes.';
  end if;
  update public.auto_pilot_generation_locks
  set locked_until = pg_catalog.now() + pg_catalog.make_interval(mins => p_lock_minutes),
      updated_at = pg_catalog.now()
  where user_id = p_user_id
    and social_account_id = p_social_account_id
    and generation_date = p_generation_date
    and status = 'processing'
    and lease_token = p_lease_token
    and locked_until > pg_catalog.now()
  returning true into v_updated;
  return coalesce(v_updated, false);
end;
$function$;

create function public.finish_auto_pilot_generation_lock(
  p_user_id uuid, p_social_account_id uuid, p_generation_date date,
  p_status text, p_lease_token uuid
) returns boolean
language plpgsql security definer set search_path = ''
as $function$
declare
  v_updated boolean := false;
begin
  if p_status not in ('completed', 'failed') then
    raise exception 'Status must be completed or failed.';
  end if;
  update public.auto_pilot_generation_locks
  set status = p_status, locked_until = null, lease_token = null,
      updated_at = pg_catalog.now()
  where user_id = p_user_id
    and social_account_id = p_social_account_id
    and generation_date = p_generation_date
    and status = 'processing'
    and lease_token = p_lease_token
  returning true into v_updated;
  return coalesce(v_updated, false);
end;
$function$;

-- These SECURITY DEFINER lock RPCs are internal scheduler operations only.
-- Never expose caller-controlled user IDs through the public Data API.
revoke all on function public.try_acquire_auto_pilot_generation_lock(uuid,uuid,date,integer,uuid) from public, anon, authenticated;
revoke all on function public.heartbeat_auto_pilot_generation_lock(uuid,uuid,date,uuid,integer) from public, anon, authenticated;
revoke all on function public.finish_auto_pilot_generation_lock(uuid,uuid,date,text,uuid) from public, anon, authenticated;
grant execute on function public.try_acquire_auto_pilot_generation_lock(uuid,uuid,date,integer,uuid) to service_role;
grant execute on function public.heartbeat_auto_pilot_generation_lock(uuid,uuid,date,uuid,integer) to service_role;
grant execute on function public.finish_auto_pilot_generation_lock(uuid,uuid,date,text,uuid) to service_role;

revoke all on function public.save_auto_pilot_settings(uuid,boolean,time,time,jsonb) from public, anon;
grant execute on function public.save_auto_pilot_settings(uuid,boolean,time,time,jsonb) to authenticated;

commit;

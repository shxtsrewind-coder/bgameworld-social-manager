-- Folder Auto-Pilot: one daily post count per account, spread evenly across a
-- posting window, and a stop-and-flag rule when a folder's content runs out.
--
-- * daily_posts replaces daily_videos + daily_images. The old columns are kept
--   (no longer read by the scheduler) so existing rows and history stay intact.
-- * posting_time is now the window start; window_end_time is the window end.
-- * exhausted_at is set by the scheduler when every item in the folder has been
--   posted (or scheduled) for that account, and cleared when new media arrives.
-- * Missed deliveries are cancelled instead of being published late in a burst.
-- Does not publish anything and does not touch the legacy publishing_queue.

begin;

alter table public.folder_account_autopilot_settings
  add column if not exists daily_posts integer,
  add column if not exists window_end_time time without time zone,
  add column if not exists exhausted_at timestamptz;

-- Carry existing quotas over: videos + images (YouTube counts videos only).
update public.folder_account_autopilot_settings s
set daily_posts = least(50, greatest(1,
      s.daily_videos + case when sa.platform = 'youtube' then 0 else s.daily_images end))
from public.social_accounts sa
where sa.id = s.social_account_id
  and s.daily_posts is null;

update public.folder_account_autopilot_settings
set daily_posts = coalesce(daily_posts, 3),
    window_end_time = coalesce(window_end_time, greatest(posting_time, time '22:00'));

alter table public.folder_account_autopilot_settings
  alter column daily_posts set default 3,
  alter column daily_posts set not null,
  alter column window_end_time set default '22:00',
  alter column window_end_time set not null;

alter table public.folder_account_autopilot_settings
  drop constraint if exists folder_account_autopilot_settings_nonzero_quota;

alter table public.folder_account_autopilot_settings
  add constraint folder_account_autopilot_settings_daily_posts_range
    check (daily_posts between 1 and 50),
  add constraint folder_account_autopilot_settings_window_order
    check (window_end_time >= posting_time);

comment on column public.folder_account_autopilot_settings.daily_posts is
  'Posts per day for this folder/account pair, spread evenly from posting_time to window_end_time.';
comment on column public.folder_account_autopilot_settings.posting_time is
  'Local time of the first post of the day (window start).';
comment on column public.folder_account_autopilot_settings.window_end_time is
  'Local time of the last post of the day (window end).';
comment on column public.folder_account_autopilot_settings.exhausted_at is
  'Set when the folder has no unposted media left for this account; cleared when new media is added.';
comment on column public.folder_account_autopilot_settings.daily_videos is
  'Deprecated: replaced by daily_posts. Not read by the scheduler.';
comment on column public.folder_account_autopilot_settings.daily_images is
  'Deprecated: replaced by daily_posts. Not read by the scheduler.';

-- Cancel deliveries that are too late to publish, so a scheduler outage never
-- turns into a burst of posts. The item becomes available for a later slot.
create or replace function public.cancel_missed_content_platform_deliveries(
  p_max_late_minutes integer default 60
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  if p_max_late_minutes < 5 or p_max_late_minutes > 1440 then
    raise exception 'Invalid lateness window';
  end if;

  with missed as (
    update public.content_platform_deliveries d
    set status = 'cancelled',
        last_error = 'Missed its posting time because the scheduler did not run. The item will be used in a later slot.',
        updated_at = pg_catalog.now()
    where d.status = 'scheduled'
      and d.scheduled_at < pg_catalog.now() - pg_catalog.make_interval(mins => p_max_late_minutes)
    returning d.id, d.user_id, d.attempts
  )
  insert into public.content_platform_delivery_history
    (delivery_id, user_id, event, attempt_number, details)
  select id, user_id, 'cancelled', attempts, '{"reason":"missed_posting_time"}'::jsonb
  from missed;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Cancel a folder/account pair's upcoming deliveries so the scheduler replans
-- them with new settings (or stops, when the pair is switched off).
create or replace function public.cancel_upcoming_folder_account_deliveries(
  p_user_id uuid,
  p_category_id uuid,
  p_social_account_id uuid,
  p_reason text default 'settings_changed'
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  if p_reason is null or length(p_reason) > 100 then
    raise exception 'Invalid cancellation reason';
  end if;

  with upcoming as (
    update public.content_platform_deliveries d
    set status = 'cancelled',
        last_error = null,
        updated_at = pg_catalog.now()
    where d.user_id = p_user_id
      and d.category_id = p_category_id
      and d.social_account_id = p_social_account_id
      and d.status = 'scheduled'
      and d.scheduled_at > pg_catalog.now()
    returning d.id, d.user_id, d.attempts
  )
  insert into public.content_platform_delivery_history
    (delivery_id, user_id, event, attempt_number, details)
  select id, user_id, 'cancelled', attempts, pg_catalog.jsonb_build_object('reason', p_reason)
  from upcoming;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Per-setting progress for the Auto-Pilot page, aggregated in the database so
-- large delivery histories are not paged through the API.
create or replace function public.folder_autopilot_status(
  p_user_id uuid,
  p_max_failed_attempts integer default 3
)
returns table (
  setting_id uuid,
  rotation_number integer,
  total_items integer,
  posted integer,
  scheduled integer,
  next_scheduled_at timestamptz,
  last_published_at timestamptz,
  skipped_failures integer,
  needs_review integer,
  last_error text
)
language sql
stable
security invoker
set search_path = ''
as $$
  with s as (
    select fs.id, fs.user_id, fs.category_id, fs.social_account_id, sa.platform
    from public.folder_account_autopilot_settings fs
    join public.social_accounts sa on sa.id = fs.social_account_id
    where fs.user_id = p_user_id
  ),
  d as (
    select s.id as setting_id, dd.status, dd.rotation_number, dd.scheduled_at,
           dd.published_at, dd.attempts, dd.last_error, dd.updated_at
    from s
    join public.content_platform_deliveries dd
      on dd.user_id = s.user_id
     and dd.category_id = s.category_id
     and dd.social_account_id = s.social_account_id
  ),
  r as (
    select d.setting_id, max(d.rotation_number) as rotation_number
    from d group by d.setting_id
  ),
  items as (
    select s.id as setting_id, count(c.id)::integer as total_items
    from s
    left join public.content c
      on c.user_id = s.user_id
     and c.category_id = s.category_id
     and c.status in ('draft', 'ready', 'published')
     and c.media_path is not null
     and c.media_path <> ''
     and (c.media_type = 'video' or (c.media_type = 'image' and s.platform <> 'youtube'))
    group by s.id
  )
  select
    s.id,
    coalesce(r.rotation_number, 1),
    coalesce(items.total_items, 0),
    (count(*) filter (where d.status = 'published' and d.rotation_number = r.rotation_number))::integer,
    (count(*) filter (where d.status = 'scheduled'))::integer,
    min(d.scheduled_at) filter (where d.status = 'scheduled'),
    max(d.published_at) filter (where d.status = 'published'),
    (count(*) filter (where d.status = 'failed'
                        and d.attempts >= p_max_failed_attempts
                        and d.rotation_number = r.rotation_number))::integer,
    (count(*) filter (where d.status = 'uncertain'))::integer,
    (array_agg(d.last_error order by d.updated_at desc)
       filter (where d.status in ('failed', 'uncertain')
                 and d.last_error is not null
                 and d.updated_at > pg_catalog.now() - interval '7 days'))[1]
  from s
  left join r on r.setting_id = s.id
  left join items on items.setting_id = s.id
  left join d on d.setting_id = s.id
  group by s.id, r.rotation_number, items.total_items;
$$;

-- Media counts per folder for the Auto-Pilot folder picker.
create or replace function public.folder_media_counts(p_user_id uuid)
returns table (category_id uuid, videos integer, images integer)
language sql
stable
security invoker
set search_path = ''
as $$
  select c.category_id,
         (count(*) filter (where c.media_type = 'video'))::integer,
         (count(*) filter (where c.media_type = 'image'))::integer
  from public.content c
  where c.user_id = p_user_id
    and c.category_id is not null
    and c.status in ('draft', 'ready', 'published')
    and c.media_path is not null
    and c.media_path <> ''
  group by c.category_id;
$$;

revoke all on function public.cancel_missed_content_platform_deliveries(integer) from public, anon, authenticated;
revoke all on function public.cancel_upcoming_folder_account_deliveries(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.folder_autopilot_status(uuid, integer) from public, anon, authenticated;
revoke all on function public.folder_media_counts(uuid) from public, anon, authenticated;
grant execute on function public.cancel_missed_content_platform_deliveries(integer) to service_role;
grant execute on function public.cancel_upcoming_folder_account_deliveries(uuid, uuid, uuid, text) to service_role;
grant execute on function public.folder_autopilot_status(uuid, integer) to service_role;
grant execute on function public.folder_media_counts(uuid) to service_role;

commit;

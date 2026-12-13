-- Daily follower/subscriber counts per connected account, refreshed at most
-- hourly by the Auto-Pilot timer run. One row per account per Africa/Lagos
-- day holds that day's latest numbers, so growth can be shown over time.
-- Written only by the server (service role).

create table if not exists public.social_account_stats (
  social_account_id uuid not null references public.social_accounts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  captured_on date not null,
  followers bigint check (followers is null or followers >= 0),
  views bigint check (views is null or views >= 0),
  media_count bigint check (media_count is null or media_count >= 0),
  updated_at timestamptz not null default now(),
  primary key (social_account_id, captured_on)
);

create index if not exists social_account_stats_user_day_idx
  on public.social_account_stats (user_id, captured_on desc);

alter table public.social_account_stats enable row level security;

revoke all on public.social_account_stats from anon, authenticated;
grant select, insert, update, delete on public.social_account_stats to service_role;

comment on column public.social_account_stats.followers is
  'Facebook Page followers, Instagram followers or YouTube subscribers (null if hidden).';
comment on column public.social_account_stats.views is 'YouTube channel views (null for other platforms).';
comment on column public.social_account_stats.media_count is 'Instagram posts or YouTube videos on the account.';

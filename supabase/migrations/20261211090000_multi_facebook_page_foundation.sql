-- Multi-Facebook-Page foundation.
-- This migration is intentionally NOT applied automatically.
-- It preserves existing content, settings, generation locks, and publishing queue rows.
-- Existing legacy rows are explicitly assigned to the original Mr. Bean FanPage.
-- New Page connections must never be used to infer ownership of legacy content.
-- Abort unless the original Mr. Bean Page is present exactly once for each affected user.

begin;

do $$
declare
  affected_user uuid;
  legacy_page_count integer;
begin
  for affected_user in
    select user_id from public.content
    union
    select user_id from public.auto_pilot_settings
    union
    select user_id from public.auto_pilot_category_settings
    union
    select user_id from public.auto_pilot_generation_locks
  loop
    select count(*) into legacy_page_count
    from public.social_accounts
    where user_id = affected_user
      and platform = 'facebook'
      and platform_account_id = '1486405157887685'
      and is_connected = true;

    if legacy_page_count <> 1 then
      raise exception
        'Cannot safely assign legacy rows for user %: expected exactly one connected legacy Mr. Bean FanPage (1486405157887685), found %',
        affected_user, legacy_page_count;
    end if;
  end loop;
end $$;

alter table public.content
  add column social_account_id uuid;

update public.content c
set social_account_id = (
  select sa.id
  from public.social_accounts sa
  where sa.user_id = c.user_id
    and sa.platform = 'facebook'
    and sa.platform_account_id = '1486405157887685'
    and sa.is_connected = true
);

alter table public.content
  alter column social_account_id set not null,
  add constraint content_social_account_id_fkey
    foreign key (social_account_id) references public.social_accounts(id) on delete restrict;

create index content_user_social_account_created_idx
  on public.content (user_id, social_account_id, created_at desc);

-- Auto-Pilot settings become independently addressable per Facebook Page.
alter table public.auto_pilot_settings
  add column social_account_id uuid;

update public.auto_pilot_settings s
set social_account_id = (
  select sa.id
  from public.social_accounts sa
  where sa.user_id = s.user_id
    and sa.platform = 'facebook'
    and sa.platform_account_id = '1486405157887685'
    and sa.is_connected = true
);

alter table public.auto_pilot_settings
  alter column social_account_id set not null,
  drop constraint auto_pilot_settings_pkey,
  add constraint auto_pilot_settings_pkey primary key (user_id, social_account_id),
  add constraint auto_pilot_settings_social_account_id_fkey
    foreign key (social_account_id) references public.social_accounts(id) on delete restrict;

alter table public.auto_pilot_category_settings
  add column social_account_id uuid;

update public.auto_pilot_category_settings s
set social_account_id = (
  select sa.id
  from public.social_accounts sa
  where sa.user_id = s.user_id
    and sa.platform = 'facebook'
    and sa.platform_account_id = '1486405157887685'
    and sa.is_connected = true
);

alter table public.auto_pilot_category_settings
  alter column social_account_id set not null,
  drop constraint auto_pilot_category_settings_user_category_key,
  add constraint auto_pilot_category_settings_user_account_category_key
    unique (user_id, social_account_id, category_id),
  add constraint auto_pilot_category_settings_social_account_id_fkey
    foreign key (social_account_id) references public.social_accounts(id) on delete restrict;

-- Generation leases must be isolated by Page so one Page cannot block another.
alter table public.auto_pilot_generation_locks
  add column social_account_id uuid;

update public.auto_pilot_generation_locks l
set social_account_id = (
  select sa.id
  from public.social_accounts sa
  where sa.user_id = l.user_id
    and sa.platform = 'facebook'
    and sa.platform_account_id = '1486405157887685'
    and sa.is_connected = true
);

alter table public.auto_pilot_generation_locks
  alter column social_account_id set not null,
  drop constraint auto_pilot_generation_locks_pkey,
  add constraint auto_pilot_generation_locks_pkey
    primary key (user_id, social_account_id, generation_date),
  add constraint auto_pilot_generation_locks_social_account_id_fkey
    foreign key (social_account_id) references public.social_accounts(id) on delete restrict;

-- Verify every existing queue row still points to content assigned to the same Page.
do $$
begin
  if exists (
    select 1
    from public.publishing_queue q
    join public.content c on c.id = q.content_id
    where q.user_id <> c.user_id
       or q.social_account_id <> c.social_account_id
  ) then
    raise exception
      'Publishing queue/content Page mismatch detected. No queue rows were changed; investigate before retrying.';
  end if;
end $$;

commit;

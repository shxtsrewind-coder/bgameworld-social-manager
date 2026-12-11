-- Functional smoke tests for shared-media schema and worker RPCs.
\set ON_ERROR_STOP on

insert into auth.users(id) values
  ('00000000-0000-4000-8000-000000000001'),
  ('00000000-0000-4000-8000-000000000002');

insert into public.content_categories(id, user_id) values
  ('10000000-0000-4000-8000-000000000001',
   '00000000-0000-4000-8000-000000000001');

insert into public.social_accounts(id, user_id, platform) values
  ('20000000-0000-4000-8000-000000000001',
   '00000000-0000-4000-8000-000000000001', 'facebook');

insert into public.content(id, user_id) values
  ('30000000-0000-4000-8000-000000000001',
   '00000000-0000-4000-8000-000000000001');

insert into public.media_assets(
  id, user_id, category_id, storage_path, media_type
) values (
  '40000000-0000-4000-8000-000000000001',
  '00000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',
  'ci-tests/shared-media.jpg', 'image'
);

insert into public.media_asset_targets(
  id, user_id, media_asset_id, social_account_id, content_id,
  scheduled_at, status
) values (
  '50000000-0000-4000-8000-000000000001',
  '00000000-0000-4000-8000-000000000001',
  '40000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000001',
  '30000000-0000-4000-8000-000000000001',
  now() - interval '1 minute', 'scheduled'
);

-- Assert browser roles have no direct access, while the server role has
-- only the explicit privileges needed by the worker.
do $
begin
  if has_table_privilege('anon', 'public.media_assets', 'select')
     or has_table_privilege('authenticated', 'public.media_assets', 'select')
     or has_table_privilege('anon', 'public.media_asset_targets', 'select')
     or has_table_privilege('authenticated', 'public.media_asset_target_history', 'select') then
    raise exception 'Browser roles unexpectedly have shared-media table access';
  end if;
  if not has_table_privilege('service_role', 'public.media_assets', 'select')
     or not has_table_privilege('service_role', 'public.media_assets', 'insert')
     or not has_table_privilege('service_role', 'public.media_asset_targets', 'update')
     or not has_table_privilege('service_role', 'public.media_asset_target_history', 'insert') then
    raise exception 'service_role is missing required shared-media privileges';
  end if;
  if has_function_privilege('anon', 'public.claim_due_media_asset_targets(integer,integer)', 'execute')
     or has_function_privilege('authenticated', 'public.claim_due_media_asset_targets(integer,integer)', 'execute') then
    raise exception 'Browser roles unexpectedly have worker RPC execution';
  end if;
end $;

do $
declare
  claimed_count integer;
  target_status text;
  history_count integer;
  recovered_count integer;
begin
  execute 'set role service_role';
  select count(*) into claimed_count
  from public.claim_due_media_asset_targets(5, 15);
  execute 'reset role';

  if claimed_count <> 1 then
    raise exception 'Expected one target claim, got %', claimed_count;
  end if;

  select status into target_status
  from public.media_asset_targets
  where id = '50000000-0000-4000-8000-000000000001';

  if target_status <> 'processing' then
    raise exception 'Expected processing status, got %', target_status;
  end if;

  select count(*) into history_count
  from public.media_asset_target_history
  where target_id = '50000000-0000-4000-8000-000000000001'
    and event_type = 'claimed';

  if history_count <> 1 then
    raise exception 'Expected one claim history row, got %', history_count;
  end if;

  update public.media_asset_targets
  set claim_expires_at = now() - interval '1 minute'
  where id = '50000000-0000-4000-8000-000000000001';

  recovered_count := public.recover_expired_media_asset_target_claims();
  if recovered_count <> 1 then
    raise exception 'Expected one expired claim recovery, got %', recovered_count;
  end if;

  select status into target_status
  from public.media_asset_targets
  where id = '50000000-0000-4000-8000-000000000001';

  if target_status <> 'uncertain' then
    raise exception 'Expected uncertain status after recovery, got %', target_status;
  end if;

  if exists (
    select 1 from public.media_asset_targets
    where id = '50000000-0000-4000-8000-000000000001'
      and (claim_token is not null or claim_expires_at is not null)
  ) then
    raise exception 'Recovered target retained a claim lease';
  end if;
end $$;

-- Cross-user references must be rejected by the composite ownership FKs.
do $$
begin
  begin
    insert into public.media_asset_targets(
      user_id, media_asset_id, social_account_id, status
    ) values (
      '00000000-0000-4000-8000-000000000002',
      '40000000-0000-4000-8000-000000000001',
      '20000000-0000-4000-8000-000000000001',
      'draft'
    );
    raise exception 'Cross-user target reference unexpectedly succeeded';
  exception when foreign_key_violation then
    null;
  end;
end $$;

select 'shared-media SQL smoke tests passed' as result;

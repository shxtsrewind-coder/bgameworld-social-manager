-- Disposable PostgreSQL baseline for shared-media SQL tests.
-- This is intentionally a minimal contract fixture, not a production schema dump.
create schema if not exists auth;
create table auth.users (
  id uuid primary key
);
create table public.content_categories (
  id uuid primary key,
  user_id uuid null references auth.users(id)
);
create table public.social_accounts (
  id uuid primary key,
  user_id uuid not null references auth.users(id),
  platform text not null,
  constraint social_accounts_user_id_id_key unique (user_id, id)
);
create table public.content (
  id uuid primary key,
  user_id uuid not null references auth.users(id)
);
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
grant usage on schema public, auth to anon, authenticated, service_role;
grant select on public.social_accounts to service_role;

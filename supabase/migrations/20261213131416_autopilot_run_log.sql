-- Records each Auto-Pilot timer run that reached the app, so the dashboard can
-- show when posting last ran and warn when the timer stops (for example when
-- CRON_SECRET no longer matches). Written only by the server (service role).

create table if not exists public.autopilot_runs (
  id bigint generated always as identity primary key,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  summary jsonb not null default '{}'::jsonb check (jsonb_typeof(summary) = 'object'),
  error text
);

create index if not exists autopilot_runs_started_idx
  on public.autopilot_runs (started_at desc);

alter table public.autopilot_runs enable row level security;

revoke all on public.autopilot_runs from anon, authenticated;
grant select, insert, update, delete on public.autopilot_runs to service_role;
grant usage, select on sequence public.autopilot_runs_id_seq to service_role;

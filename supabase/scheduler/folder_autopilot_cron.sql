-- Folder Auto-Pilot trigger: calls the app every 5 minutes from inside Supabase.
-- Live in project qzmzpvaoiihifcdnzyei since 2026-12-13 (cron job "folder-account-autopilot").
--
-- This is the only Auto-Pilot timer (the GitHub Actions timer and the old
-- bgameworld-* Supabase jobs were removed on 2026-12-13).
-- It reuses the Vault secrets the older bgameworld cron jobs already use:
--   bgameworld_app_url      the live site, e.g. https://your-site.example (no trailing slash)
--   bgameworld_cron_secret  must equal the app's CRON_SECRET environment variable
-- Re-running this file replaces the job.

select cron.unschedule(jobid) from cron.job where jobname = 'folder-account-autopilot';

select cron.schedule(
  'folder-account-autopilot',
  '*/5 * * * *',
  $job$
  select net.http_get(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'bgameworld_app_url')
      || '/api/cron/folder-account-autopilot',
    headers := jsonb_build_object(
      'Authorization',
      'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'bgameworld_cron_secret')
    ),
    timeout_milliseconds := 30000
  );
  $job$
);

-- If runs come back 401 (Unauthorized), the stored secret is out of date. Update it
-- in the SQL editor with the app's current CRON_SECRET:
--   select vault.update_secret(
--     (select id from vault.secrets where name = 'bgameworld_cron_secret'),
--     'PASTE_CRON_SECRET_HERE'
--   );
--
-- To check it is working (wait about 5 minutes, then run):
--   select status_code, content, created
--   from net._http_response order by created desc limit 5;
-- A healthy run shows status_code 202 and "Folder/account Auto-Pilot run started."
--
-- To stop the job:
--   select cron.unschedule('folder-account-autopilot');

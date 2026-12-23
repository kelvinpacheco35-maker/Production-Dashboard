-- Runs the sync every 15 minutes. Replace PROJECT_REF with the dashboard's own Supabase project ref.
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.schedule('dashboard-sync', '*/15 * * * *', $$
  select net.http_post(
    url := 'https://PROJECT_REF.supabase.co/functions/v1/dashboard-api',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', (select cron_key from public.sync_state)),
    body := '{"action":"sync"}'::jsonb, timeout_milliseconds := 120000)
$$);
select cron.schedule('dashboard-tidy', '20 8 * * *', $$
  delete from public.login_attempts where window_started < now() - interval '1 day';
  delete from cron.job_run_details where end_time < now() - interval '7 days'
$$);

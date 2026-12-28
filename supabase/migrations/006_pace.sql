-- Refreshes every 5 minutes while forms are being saved, every 30 minutes when the plant is quiet.
-- Each refresh wakes the reconciliation app's database, which costs Lovable credits, so quiet hours are read less.
-- On a skipped turn last_try is still marked, so an open screen does not start a refresh of its own (it does after 16 minutes without one).
-- Replace PROJECT_REF with the dashboard's own Supabase project ref.
create or replace function public.refresh_due(p_now timestamptz default now()) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.sheets where updated_at > p_now - interval '45 minutes')
    or (select coalesce(pending, 0) > 0 or last_ok is null or last_ok < p_now - interval '28 minutes' from public.sync_state where id = 1);
$$;
revoke all on function public.refresh_due(timestamptz) from public, anon, authenticated;
select cron.schedule('dashboard-sync', '*/5 * * * *', $$
  with due as (select public.refresh_due() as yes),
  skip as (update public.sync_state set last_try = now() where id = 1 and running_until < now() and not (select yes from due) returning 1)
  select case when (select yes from due) then net.http_post(
    url := 'https://PROJECT_REF.supabase.co/functions/v1/dashboard-api',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', (select cron_key from public.sync_state)),
    body := '{"action":"sync"}'::jsonb, timeout_milliseconds := 120000) end, (select count(*) from skip)
$$);

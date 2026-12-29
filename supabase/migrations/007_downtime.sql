-- Presses that are down right now, read from the reconciliation app when it signals a change and on every refresh.
alter table public.sync_state add column if not exists downtimes jsonb not null default '[]'::jsonb;
alter table public.sync_state add column if not exists downtimes_at timestamptz not null default 'epoch';
-- Open screens ask this every 10 seconds. It says only when the list was last read (milliseconds); the list itself needs the passcode.
create or replace function public.pulse() returns bigint
language sql stable security definer set search_path = '' as $$
  select (extract(epoch from downtimes_at) * 1000)::bigint from public.sync_state where id = 1;
$$;
revoke all on function public.pulse() from public, authenticated;
grant execute on function public.pulse() to anon, service_role;

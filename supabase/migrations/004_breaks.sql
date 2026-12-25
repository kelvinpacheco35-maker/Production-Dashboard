-- Breaks and lunch from the reconciliation app, last 60 days, replaced on every refresh.
alter table public.sync_state add column if not exists breaks jsonb not null default '[]'::jsonb;

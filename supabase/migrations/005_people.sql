-- Shifts assigned in the reconciliation app, replaced on every refresh.
alter table public.sync_state add column if not exists people jsonb not null default '[]'::jsonb;

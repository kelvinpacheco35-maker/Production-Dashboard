-- Everything here belongs to the dashboard. Nothing in the reconciliation project is changed.
-- Row level security is on with no policies: only the dashboard-api function (service role) can read or write.
create table public.sheets (
  id uuid primary key,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  data jsonb not null,
  synced_at timestamptz not null default now()
);
create index sheets_created_at on public.sheets (created_at);

create table public.products (
  item_code text primary key check (item_code = upper(regexp_replace(item_code, '\s', '', 'g')) and item_code <> ''),
  description text, customer text,
  lbs_per_case numeric check (lbs_per_case > 0),
  cph_425 numeric check (cph_425 > 0), fill_425 numeric check (fill_425 > 0), labor_425 numeric check (labor_425 > 0),
  cph_350 numeric check (cph_350 > 0), fill_350 numeric check (fill_350 > 0), labor_350 numeric check (labor_350 > 0),
  cph_press4 numeric check (cph_press4 > 0),
  same_as text, notes text,
  updated_at timestamptz not null default now(),
  check (same_as is distinct from item_code)
);

create table public.employees (
  name_key text primary key, name text not null,
  shift smallint check (shift in (1, 2, 3)),
  same_as text, verified boolean not null default false,
  updated_at timestamptz not null default now(),
  check (same_as is distinct from name_key)
);

create table public.sheet_overrides (
  sheet_id uuid primary key, excluded boolean not null default false,
  shift smallint check (shift in (1, 2, 3)), note text,
  updated_at timestamptz not null default now()
);

create table public.sync_state (
  id smallint primary key default 1 check (id = 1),
  last_ok timestamptz, last_try timestamptz, last_error text, pending integer not null default 0,
  running_until timestamptz not null default 'epoch', blocked_until timestamptz not null default 'epoch',
  source_url text, source_key text, source_username text, -- where to read the sheets; filled in by hand, never in this repository
  source_token text, source_token_expires timestamptz,
  cron_key text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
);
insert into public.sync_state (id) values (1);

create table public.login_attempts (
  client_hash text primary key, window_started timestamptz not null default now(), attempts integer not null default 0
);

create table public.change_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(), kind text not null, key text not null, before jsonb, after jsonb
);

-- Counts one failed sign-in and returns the total for this device and for everyone in the last 15 minutes.
create function public.count_failure(p_client text) returns integer
language sql security definer set search_path = '' as $$
  insert into public.login_attempts as l (client_hash, attempts) values (p_client, 1)
  on conflict (client_hash) do update set
    attempts = case when l.window_started < now() - interval '15 minutes' then 1 else l.attempts + 1 end,
    window_started = case when l.window_started < now() - interval '15 minutes' then now() else l.window_started end
  returning attempts;
$$;

-- Lets only one sync run at a time.
create function public.claim_sync() returns boolean
language sql security definer set search_path = '' as $$
  with c as (
    update public.sync_state set running_until = now() + interval '3 minutes', last_try = now()
    where id = 1 and running_until < now() and blocked_until < now() returning 1
  ) select exists (select 1 from c);
$$;

alter table public.sheets enable row level security;
alter table public.products enable row level security;
alter table public.employees enable row level security;
alter table public.sheet_overrides enable row level security;
alter table public.sync_state enable row level security;
alter table public.login_attempts enable row level security;
alter table public.change_log enable row level security;
revoke all on all tables in schema public from anon, authenticated;
revoke all on function public.count_failure(text), public.claim_sync() from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage on all sequences in schema public to service_role;
grant execute on function public.count_failure(text), public.claim_sync() to service_role;

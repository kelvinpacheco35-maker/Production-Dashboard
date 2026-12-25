-- Some products are counted by the unit on the reconciliation sheets, so they need the weight of one unit.
alter table public.products add column if not exists lbs_per_unit numeric check (lbs_per_unit > 0);

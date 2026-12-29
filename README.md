# Arlington production dashboard

Live view of the four presses, built from the incoming pallets on the Product Reconciliation sheets. It is separate from that app and only reads from it.

- `docs/` is the website (GitHub Pages serves this folder). `docs/metrics.js` holds every calculation.
- `supabase/` is the dashboard's own server and database: the refresh (every 5 minutes while forms are being saved, every 30 when the plant is quiet), the passcodes and the master data.
- `tests/` runs with `npm test`. All names and numbers in the tests are invented.

This repository is public so the site can be hosted. Never commit passwords, customer data or employee names.

## How the numbers work
- **Pounds**: incoming cases × lbs per case, or units × lbs per unit. Sheets kept in pounds are used as they are. A pallet handed off to another run counts once, for the operator who finishes it.
- **Live header**: pounds of all four presses for the shift running now, for the day so far (1st, 2nd and 3rd shift, starting at 6 AM) and for the shift before. It shows only in Live.
- **Shifts**: 1st 6:00 AM–2:30 PM, 2nd 2:00–10:30 PM, 3rd 10:00 PM–6:30 AM. The operator's assigned shift decides, including in the overlaps. It comes from Manage users in the reconciliation app, unless one is set on the Employees tab here. If the sheet is more than 90 minutes outside that shift, the clock decides and the sheet is marked.
- **Hours**: first sheet opened to last completed pallet. A sheet is often opened after its first pallet was started, so that pallet never counts as faster than the press ran for the rest of that shift. A press can score above 100%. Breaks and lunch recorded in the reconciliation app are deducted: each press can record one 15-minute break and one 30-minute lunch per shift, and each is deducted with a 3-minute allowance. Hours with a recorded break are marked on the chart. Shifts before December 28, 2026 have none recorded, so nothing is deducted there.
- **Efficiency**: target press hours ÷ hours run, where target press hours = pounds ÷ (lbs per cycle × cycles per hour), summed over products.
- **Lbs/labor hr %**: target labor hours ÷ actual labor hours. A blank headcount uses the product's labor target and is marked as estimated.
- **Bars** show efficiency by hour, colored by run, on one scale for all four presses with a 100% line. Striped blocks are pallets whose product has no targets yet: they are drawn at a fixed height and are not a score. The hour in progress is measured from the start of its first pallet to the last refresh. Work before the start or after the end of a shift stretches the first or last bar.
- **Chart switch**: Efficiency, Pounds (lbs per hour) or Cycles (per hour, estimated). In all three, a bar over its target line is that hour's efficiency. The line steps when the product changes; an hour with two products uses the target of that mix. The choice is kept on each device.
- **Runs**: one product on one PO, even over several sheets. A PO with more than three products counts as one run.
- **Missing targets**: a press gets no percentages until at least 75% of its pallets have targets, and an hour gets none until all of its pallets do.
- **Cycles per hour** is an estimate (pounds ÷ lbs per cycle). The sheets do not record cycles.
- **Doubtful entries** are marked but still count, until the sheet is corrected or left out: a quantity over three times the usual for its item (from five pallets on), the same pallet ID, item and quantity twice, and a shift above 150% efficiency.
- **Missing sheets**: if more than 10 sheets disappear from the reconciliation app's list at once, they are kept until an admin confirms with Refresh from sheets now.
- **Completion times** with AM and PM swapped are corrected from the time the sheet was open, and marked in Data check.

## Setting it up
1. In the reconciliation app, Manage Users: add an Arlington operator for the dashboard to read with.
2. Create a Supabase project, run `supabase/migrations/001_tables.sql`, then `003_units.sql`, `004_breaks.sql` and `005_people.sql`, fill in `source_url`, `source_key` and `source_username` in the `sync_state` table, and deploy `supabase/functions/dashboard-api` with JWT verification off (the function checks its own passcodes).
3. Add the function secrets `RECON_PIN`, `VIEW_PASSCODE` (6 or more characters) and `ADMIN_PASSWORD` (10 or more).
4. Put the project ref in `docs/config.js` and `supabase/migrations/002_schedule.sql`, then run the second migration.
5. In GitHub, Settings, Pages: deploy from branch `main`, folder `/docs`.

Changing a passcode in the function secrets signs out everyone who used the old one.

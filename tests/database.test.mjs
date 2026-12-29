import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import { PGlite } from '@electric-sql/pglite';
test('database: locked to visitors, one sync at a time, failures counted', async () => {
  const db = new PGlite(); await db.exec('create role anon; create role authenticated; create role service_role bypassrls; grant usage on schema public to anon, authenticated, service_role; alter default privileges in schema public grant all on tables to anon, authenticated, service_role;');
  await db.exec(fs.readFileSync(new URL('../supabase/migrations/001_tables.sql', import.meta.url), 'utf8'));
  const tables = ['sheets', 'products', 'employees', 'sheet_overrides', 'sync_state', 'login_attempts', 'change_log'];
  for (const role of ['anon', 'authenticated']) { await db.exec(`set role ${role}`); for (const t of tables) await assert.rejects(db.query(`select * from public.${t}`), /permission denied/); await assert.rejects(db.query('select public.claim_sync()'), /permission denied/); await db.exec('reset role'); }
  await db.exec('set role service_role');
  assert.equal((await db.query('select public.claim_sync() x')).rows[0].x, true); assert.equal((await db.query('select public.claim_sync() x')).rows[0].x, false);
  await db.query("select public.count_failure('a')"); assert.equal((await db.query("select public.count_failure('a') x")).rows[0].x, 2);
  await assert.rejects(db.query("insert into products(item_code) values ('a b')")); await assert.rejects(db.query("insert into products(item_code,cph_350) values ('AB',0)")); await assert.rejects(db.query("insert into employees(name_key,name,shift) values ('a','A',4)"));
  await db.query("insert into change_log(kind,key) values ('x','y')");
});

test('the timer reads often while sheets are saved and rarely when it is quiet', async () => {
  const db = new PGlite(); await db.exec('create role anon; create role authenticated; create role service_role bypassrls;');
  await db.exec(fs.readFileSync(new URL('../supabase/migrations/001_tables.sql', import.meta.url), 'utf8'));
  await db.exec(fs.readFileSync(new URL('../supabase/migrations/006_pace.sql', import.meta.url), 'utf8').split('select cron.schedule')[0]);
  const due = async () => (await db.query('select public.refresh_due() x')).rows[0].x, state = q => db.query(`update public.sync_state set ${q} where id = 1`);
  await state('last_ok = null'); assert.equal(await due(), true, 'nothing read yet');
  await state("last_ok = now() - interval '5 minutes', pending = 0"); assert.equal(await due(), false, 'quiet');
  await state("last_ok = now() - interval '29 minutes'"); assert.equal(await due(), true, 'half an hour later');
  await state("last_ok = now() - interval '5 minutes', pending = 3"); assert.equal(await due(), true, 'catching up'); await state('pending = 0');
  await db.query("insert into public.sheets(id, created_at, updated_at, data) values (gen_random_uuid(), now(), now() - interval '10 minutes', '{}')"); assert.equal(await due(), true, 'forms are being saved');
  await db.query("update public.sheets set updated_at = now() - interval '50 minutes'"); assert.equal(await due(), false);
});

test('visitors can see when the downtime list was last read, and nothing else', async () => {
  const db = new PGlite(); await db.exec('create role anon; create role authenticated; create role service_role bypassrls; grant usage on schema public to anon, authenticated, service_role;');
  for (const f of ['001_tables', '007_downtime']) await db.exec(fs.readFileSync(new URL(`../supabase/migrations/${f}.sql`, import.meta.url), 'utf8'));
  await db.query("update public.sync_state set downtimes = '[{\"press\":2}]', downtimes_at = '2026-12-29T20:00:00Z' where id = 1");
  await db.exec('set role anon'); assert.equal(+(await db.query('select public.pulse() x')).rows[0].x, Date.parse('2026-12-29T20:00:00Z')); await assert.rejects(db.query('select downtimes from public.sync_state'), /permission denied/);
});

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

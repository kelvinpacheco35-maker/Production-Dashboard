import test from 'node:test'; import assert from 'node:assert/strict'; import { setup, ENV } from './fakes.mjs';
const now0 = Date.parse('2026-12-22T18:00:00Z');
const mk = (i, o = {}) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, facility: 'Arlington', customer: 'Acme', employee: 'Ann', hpp_date: '2026-12-22', press: 1, status: 'Draft', created_at: '2026-12-22T14:00:00Z', updated_at: '2026-12-22T15:00:00Z', incoming: [], finished: [], ...o });
const range = { from: '2026-12-20T00:00:00Z', to: '2026-12-24T00:00:00Z' };
const world = (sheets = [mk(1), mk(2)], env) => { let t = now0; const x = setup(sheets, { now: () => t, env }); return { ...x, tick: m => { t += m * 60e3; } }; };
const view = async w => ({ 'x-dashboard-token': (await w.call({ action: 'unlock', passcode: 'view-pass' })).body.token });
const admin = async w => ({ 'x-dashboard-token': (await w.call({ action: 'admin', password: 'admin-pass-1' })).body.token });

test('nothing is readable without the passcode', async () => {
  const w = world(); for (const h of [{}, { 'x-dashboard-token': 'x.y' }]) assert.equal((await w.call({ action: 'data', ...range }, h)).status, 401);
  assert.equal((await w.call({ action: 'unlock', passcode: 'nope' })).status, 401);
  const good = (await view(w))['x-dashboard-token'], [b, s] = good.split('.');
  const forged = btoa(JSON.stringify({ r: 'admin', e: now0 + 1e12 })).replace(/=+$/, '') + '.' + s;
  assert.equal((await w.call({ action: 'data', ...range }, { 'x-dashboard-token': forged })).status, 401); assert.ok(b);
});
test('guessing is cut off after 10 tries', async () => {
  const w = world(); for (let i = 0; i < 10; i++) await w.call({ action: 'unlock', passcode: 'x' + i }, { 'cf-connecting-ip': '1.1.1.1' });
  assert.equal((await w.call({ action: 'unlock', passcode: 'view-pass' }, { 'cf-connecting-ip': '1.1.1.1' })).status, 429);
  assert.equal((await w.call({ action: 'unlock', passcode: 'view-pass' }, { 'cf-connecting-ip': '2.2.2.2' })).status, 200);
});
test('viewers cannot change anything, admins can', async () => {
  const w = world(), row = { item_code: ' a1 ', lbs_per_case: '34.5', lbs_per_unit: '0.75' };
  assert.equal((await w.call({ action: 'save', kind: 'product', row }, await view(w))).status, 403);
  assert.equal((await w.call({ action: 'sync' }, await view(w))).status, 403);
  const r = await w.call({ action: 'save', kind: 'product', row }, await admin(w)); assert.equal(r.body.row.item_code, 'A1'); assert.equal(r.body.row.lbs_per_case, 34.5); assert.equal(r.body.row.lbs_per_unit, 0.75);
  assert.equal((await w.call({ action: 'save', kind: 'constructor', row }, await admin(w))).status, 400);
});
test('bad entries are refused', async () => {
  const w = world(), a = await admin(w), p = row => w.call({ action: 'save', kind: 'product', row }, a), e = row => w.call({ action: 'save', kind: 'employee', row }, a);
  for (const v of ['abc', -1, 0, 1e9]) assert.equal((await p({ item_code: 'A', cph_350: v })).status, 400);
  assert.equal((await p({ item_code: '' })).status, 400); assert.equal((await p({ item_code: 'A', same_as: 'A' })).status, 400); assert.equal((await p({ item_code: 'A', same_as: 'MISSING' })).status, 400);
  await p({ item_code: 'A' }); assert.equal((await p({ item_code: 'B', same_as: 'a' })).status, 200); assert.equal((await p({ item_code: 'A', same_as: 'B' })).status, 400);
  assert.equal((await e({ name: 'Ann', shift: 4 })).status, 400); assert.equal((await e({ name: 'Ann', verified: true })).status, 400); assert.equal((await e({ name: 'Ann', shift: 1, verified: true })).status, 200);
});
test('expired and changed passcodes stop working', async () => {
  const w = world(), a = await admin(w), v = await view(w); w.tick(13 * 60);
  assert.equal((await w.call({ action: 'save', kind: 'product', row: { item_code: 'A' } }, a)).status, 401); assert.equal((await w.call({ action: 'data', ...range }, v)).status, 200);
  const other = world(undefined, { ...ENV, VIEW_PASSCODE: 'changed-1' }); assert.equal((await other.call({ action: 'data', ...range }, v)).status, 401);
  assert.equal((await world(undefined, { ...ENV, VIEW_PASSCODE: '' }).call({ action: 'unlock', passcode: '' })).status, 503);
});
test('sync only reads, fetches only what changed, and drops voided sheets', async () => {
  const w = world(), cron = { 'x-cron-key': 'cron-secret' };
  assert.equal((await w.call({ action: 'sync' }, { 'x-cron-key': 'bad' })).status, 403);
  assert.equal((await w.call({ action: 'sync' }, cron)).body.updated, 2); w.tick(15);
  w.source.calls.length = 0; w.source.sheets[0].updated_at = '2026-12-22T17:59:00Z'; w.source.sheets.push(mk(3));
  assert.equal((await w.call({ action: 'sync' }, cron)).body.updated, 2); assert.deepEqual(w.source.calls, ['list', 'get', 'get', 'plan_list'], 'reuses its sign-in');
  w.tick(15); w.source.sheets.splice(1, 1); await w.call({ action: 'sync' }, cron); assert.equal(w.store.sheetsMap.size, 2);
  assert.ok(w.source.calls.every(c => ['login', 'list', 'get', 'plan_list'].includes(c)));
  assert.ok(![...w.store.sheetsMap.values()].some(s => 'notes' in s)); assert.equal(w.store.t.employees.get('ann').name, 'Ann');
});
test('a long backlog is worked off over several runs', async () => {
  const w = world(Array.from({ length: 60 }, (_, i) => mk(i + 1))), cron = { 'x-cron-key': 'cron-secret' };
  const left = []; for (let i = 0; i < 3; i++) { left.push((await w.call({ action: 'sync' }, cron)).body.pending); w.tick(15); } assert.deepEqual(left, [35, 10, 0]);
  w.source.calls.length = 0; w.source.sheets.forEach(s => { s.updated_at = '2026-12-22T17:59:00Z'; }); w.source.tokens.clear(); await w.call({ action: 'sync' }, cron); assert.ok(w.source.calls.length <= 30, 'stays inside the host limit');
});
test('signs in again when its session has ended', async () => {
  const w = world(), cron = { 'x-cron-key': 'cron-secret' }; await w.call({ action: 'sync' }, cron); w.source.tokens.clear(); w.tick(15);
  assert.equal((await w.call({ action: 'sync' }, cron)).body.ok, true);
});
test('a wrong PIN pauses the sync so the account is not locked, and old data stays up', async () => {
  const w = world(undefined, { ...ENV, SOURCE_PIN: '000000' }), cron = { 'x-cron-key': 'cron-secret' };
  for (let i = 0; i < 4; i++) { await w.call({ action: 'sync' }, cron); w.tick(4); } assert.equal(w.source.calls.filter(c => c === 'login').length, 1);
  const d = await w.call({ action: 'data', ...range }, await view(w)); assert.equal(d.status, 200); assert.match(d.body.status.error, /Could not sign in/);
});
test('if the timer is late the first visitor refreshes the data', async () => {
  const w = world(), d = await w.call({ action: 'data', ...range }, await view(w)); assert.equal(d.body.sheets.length, 2); assert.equal(d.body.status.error, null);
});
test('a failed refresh does not sign the admin out', async () => {
  const w = world(undefined, { ...ENV, SOURCE_PIN: '000000' }); assert.equal((await w.call({ action: 'sync' }, await admin(w))).status, 502);
});

test('breaks are read in full each time; an app without them, or a failed read, changes nothing', async () => {
  const cron = { 'x-cron-key': 'cron-secret' }, w = world(), rows = async () => (await w.call({ action: 'data', ...range }, await view(w))).body.breaks;
  await w.call({ action: 'sync' }, cron); assert.deepEqual(await rows(), []);
  const b = { id: 'x', press: 2, shift: 1, shift_date: '2026-12-22', kind: 'Lunch', minutes: 30, started_at: '2026-12-22T17:00:00Z', by_name: 'Ann' };
  w.source.breaks = [b]; w.tick(4); await w.call({ action: 'sync' }, cron); const got = await rows(); assert.equal(got.length, 1); assert.equal(got[0].minutes, 30); assert.equal(got[0].by_name, undefined, 'no names leave the app with it');
  w.source.breaks = undefined; w.tick(4); await w.call({ action: 'sync' }, cron); assert.equal((await rows()).length, 1);
  w.source.breaks = []; w.tick(4); await w.call({ action: 'sync' }, cron); assert.equal((await rows()).length, 0, 'a cancelled break disappears');
});

test('assigned shifts come with the breaks, and nothing else about the accounts', async () => {
  const cron = { 'x-cron-key': 'cron-secret' }, w = world(); w.source.breaks = []; w.source.people = [{ id: 'secret-id', username: 'ann1', name: 'Ann', shift: 2, names: ['Ann', 'Anne'] }];
  await w.call({ action: 'sync' }, cron); assert.deepEqual((await w.call({ action: 'data', ...range }, await view(w))).body.people, [{ name: 'Ann', shift: 2, names: ['Ann', 'Anne'] }]);
});

test('a pallet handed off to another run counts once, for the operator who finishes it', async () => {
  const cron = { 'x-cron-key': 'cron-secret' }, w = world(), s = w.source.sheets[0], pal = n => ({ id: 'p' + n, item_code: 'A', pallet_id: 'P' + n, lot_number: 'L', cases_received: 40 });
  s.incoming = [pal(1), pal(2), pal(3)]; s.finished = [{ pallet_id: 'F1', full_cases: 40, completion_time: '08:00:00' }, { pallet_id: 'F3', full_cases: 40, completion_time: '09:00:00' }];
  s.handoff = { rows: { p2: { given: true, to: null, from: null }, p3: { given: false, to: null, from: { id: 'z', run: 1 } } } };
  await w.call({ action: 'sync' }, cron); const got = w.store.sheetsMap.get(s.id);
  assert.deepEqual(got.incoming.map(i => i.pallet_id), ['P1', 'P3']); assert.equal(got.finished[1].pallet_id, 'F3'); assert.equal('handoff' in got, false);
});

test('adding a product that is already in the list is refused and keeps its numbers', async () => {
  const w = world(), a = await admin(w), save = (row, extra) => w.call({ action: 'save', kind: 'product', row, ...extra }, a);
  await save({ item_code: 'A1', lbs_per_case: 25, cph_350: 8 });
  const again = await save({ item_code: ' a1 ' }, { create: true }); assert.equal(again.status, 409); assert.match(again.body.error, /A1/);
  await save({ item_code: 'a1' }); // a screen still open from before this change does not say that it is adding
  const p = w.store.t.products.get('A1'); assert.equal(p.lbs_per_case, 25); assert.equal(p.cph_350, 8);
  assert.equal((await save({ item_code: 'NEW' }, { create: true })).status, 200);
});
test('two admins editing different boxes of one row keep both changes', async () => {
  const w = world(), a = await admin(w), save = (kind, row, changed) => w.call({ action: 'save', kind, row, changed }, a);
  const p = { item_code: 'A1', cph_350: 8, fill_350: 500 }; await save('product', p);
  await save('product', { ...p, cph_350: 9 }, ['cph_350']); const r = await save('product', { ...p, fill_350: '' }, ['fill_350']); // the second screen still shows 8
  assert.equal(r.body.row.cph_350, 9); assert.equal(r.body.row.fill_350, null, 'an emptied box is still cleared');
  const e = { name: 'Ann', shift: 1, same_as: '', verified: false }; await save('employee', e);
  await save('employee', { ...e, shift: 2 }, ['shift']); assert.equal((await save('employee', { ...e, verified: true }, ['verified'])).body.row.shift, 2);
  assert.equal((await save('employee', { ...e, shift: '' }, ['shift'])).status, 400, 'verified still needs a shift');
  const o = { sheet_id: mk(1).id, shift: '', excluded: false }; await save('override', { ...o, shift: 2 }, ['shift']);
  const s = (await save('override', { ...o, excluded: true }, ['excluded'])).body.row; assert.equal(s.shift, 2); assert.equal(s.excluded, true);
});
test('a list that is suddenly short removes nothing until an admin confirms that number', async () => {
  const w = world(Array.from({ length: 20 }, (_, i) => mk(i + 1))), cron = { 'x-cron-key': 'cron-secret' }; await w.call({ action: 'sync' }, cron);
  const all = w.source.sheets, size = () => w.store.sheetsMap.size; w.source.sheets = all.slice(0, 1); w.tick(5);
  assert.equal((await w.call({ action: 'sync' }, cron)).body.held, 19); assert.equal(size(), 20);
  assert.match((await w.call({ action: 'data', ...range }, await view(w))).body.status.error, /19 sheets/);
  w.source.sheets = []; w.tick(5); assert.equal((await w.call({ action: 'sync', remove: 20 }, await admin(w))).body.held, 20, 'an empty list is never believed'); assert.equal(size(), 20);
  w.source.sheets = all.slice(0, 1); w.tick(5); await w.call({ action: 'sync', remove: 5 }, await admin(w)); assert.equal(size(), 20, 'more are missing than were confirmed');
  w.tick(5); assert.equal((await w.call({ action: 'sync', remove: 19 }, await admin(w))).body.held, 0); assert.equal(size(), 1);
  assert.equal((await w.call({ action: 'data', ...range }, await view(w))).body.status.error, null);
});

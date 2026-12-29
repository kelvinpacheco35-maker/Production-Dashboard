import test from 'node:test'; import assert from 'node:assert/strict'; import * as M from '../docs/metrics.js';
const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} vs ${b}`);
let n = 0;
// Times are plant clock in December (UTC-6). Example names and numbers are invented.
const at = (d, t) => new Date(Date.parse(`${d}T${t}:00-06:00`)).toISOString();
const sheet = o => ({ id: String(++n), press: 3, customer: 'Acme', po: '1', employee: 'Ann', headcount: 4, measurement_mode: 'Cases', status: 'Completed', void_state: null, ...o,
  incoming: (o.q || o.times.map(() => 40)).map((c, i) => ({ item_code: (o.items || [])[i] || 'A1', pallet_id: `${i}`, cases_received: c })), finished: o.times.map((t, i) => ({ pallet_id: `${i}`, full_cases: 1, completion_time: t && t + ':00' })) });
const products = M.toMap([{ item_code: 'A1', lbs_per_case: 25, cph_350: 8, fill_350: 500, labor_350: 4, cph_425: 10, fill_425: 600, labor_425: 5, cph_press4: 9 }, { item_code: 'B2', lbs_per_case: 10, cph_350: 5, fill_350: 400, labor_350: 2 }, { item_code: 'A11', same_as: 'A1' }], p => p.item_code);
const staff = M.toMap([{ name_key: 'ann', name: 'Ann', shift: 1 }, { name_key: 'bob', name: 'Bob', shift: 2 }, { name_key: 'cy', name: 'Cy', shift: 3 }, { name_key: 'an', name: 'An', same_as: 'ann' }], e => e.name_key);
const D = '2026-12-22', run = (sheets, press = 3, shift = 1, date = D, ov) => M.pressShift(M.buildPallets(sheets, products, staff, ov), press, date, shift);

test('one product: pounds from incoming cases, hours from first sheet to last pallet, no breaks taken out', () => {
  const r = run([sheet({ created_at: at(D, '06:00'), submitted_at: at(D, '08:30'), times: ['07:00', '08:00'] })]);
  assert.equal(r.pounds, 2000); near(r.hours, 2); near(r.lbsPerHour, 1000); near(r.targetLbsPerHour, 4000);
  near(r.efficiency, .25); near(r.cyclesPerHour, 2); near(r.laborPct, .25); near(r.targetPounds, 8000);
  assert.equal(r.buckets.length, 9); assert.equal(r.buckets[1].lbs, 1000); assert.equal(r.buckets[2].lbs, 1000);
});
test('product mix and crew size follow the plant formula: target labor hours ÷ actual labor hours', () => {
  const r = run([sheet({ created_at: at(D, '06:00'), submitted_at: at(D, '07:05'), times: ['07:00'], q: [160] }), sheet({ created_at: at(D, '07:05'), submitted_at: at(D, '08:10'), times: ['08:00'], items: ['B2'], q: [200], headcount: 3 })]);
  near(r.efficiency, (4000 / 4000 + 2000 / 2000) / 2); near(r.laborPct, (1 * 4 + 1 * 2) / (1 * 4 + 1 * 3));
});
test('the half hour at the end of a shift is shown as an hourly rate', () => {
  const b = run([sheet({ created_at: at(D, '13:30'), submitted_at: at(D, '14:20'), times: ['14:10'] })]).buckets.at(-1);
  assert.equal(b.lbs, 1000); near(b.lbsPerHour, 2000); near(b.efficiency, .5);
});
test('overlap goes to the operator who captured it', () => {
  const s = [sheet({ created_at: at(D, '14:00'), submitted_at: at(D, '14:20'), times: ['14:15'] }), sheet({ employee: 'Bob', created_at: at(D, '14:05'), submitted_at: at(D, '14:40'), times: ['14:15'] })];
  assert.equal(run(s, 3, 1).pallets, 1); assert.equal(run(s, 3, 2).pallets, 1);
  assert.equal(run([sheet({ employee: 'an', created_at: at(D, '14:00'), submitted_at: at(D, '14:29'), times: ['14:25'] })], 3, 1).pallets, 1, 'matched misspelling');
});
test('third shift belongs to the day it started, on both sides of midnight', () => {
  const s = [sheet({ employee: 'Cy', created_at: at(D, '22:10'), submitted_at: at('2026-12-23', '02:00'), times: ['23:30', '00:30', '01:45'] }), sheet({ employee: 'Cy', created_at: at('2026-12-23', '04:00'), submitted_at: at('2026-12-23', '06:20'), times: ['05:50', '06:15'] })];
  const r = run(s, 3, 3); assert.equal(r.pallets, 5); assert.deepEqual(r.buckets.map(b => b.pallets), [0, 1, 1, 1, 0, 0, 0, 1, 1]);
  assert.equal(run(s, 3, 3, '2026-12-23').pallets, 0);
});
test('AM/PM slips are corrected and marked', () => {
  const s = sheet({ created_at: at(D, '11:50'), submitted_at: at(D, '14:10'), times: ['23:43', '12:45', '13:50'] }), t = M.resolveTimes(s);
  assert.equal(M.clock(t[0].t), '11:43 AM'); assert.equal(t[0].flag, 'ampm'); assert.equal(t[1].flag, null);
  const night = M.resolveTimes(sheet({ created_at: at(D, '22:34'), submitted_at: at('2026-12-23', '04:02'), times: ['22:34', '11:47', '00:15'] }));
  assert.equal(M.clock(night[1].t), '11:47 PM'); assert.ok(night[0].t < night[1].t && night[1].t < night[2].t);
});
test('paper caught up at the end of a shift is trusted, impossible times are marked', () => {
  const t = M.resolveTimes(sheet({ created_at: at(D, '13:26'), submitted_at: at(D, '13:27'), times: ['07:10', '09:35', '13:07'] }));
  assert.deepEqual(t.map(x => x.flag), [null, null, null]);
  assert.equal(M.resolveTimes(sheet({ created_at: at(D, '08:00'), submitted_at: at(D, '08:10'), times: ['15:00'] }))[0].flag, 'doubt');
});
test('open pallets wait, blank headcount uses the labor target and says so', () => {
  const r = run([sheet({ status: 'Draft', headcount: null, created_at: at(D, '06:00'), updated_at: at(D, '07:01'), times: ['07:00', null] })]);
  assert.equal(r.pallets, 1); assert.equal(r.pounds, 1000); assert.equal(r.laborEstimated, true); near(r.laborPct, .25);
});
test('missing master data never turns into a zero or a wrong percentage', () => {
  const r = run([sheet({ created_at: at(D, '06:00'), submitted_at: at(D, '08:10'), times: ['07:00', '08:00'], items: ['ZZ', 'A1'] })]);
  assert.equal(r.lbsMissing, 40); assert.equal(r.pounds, 1000); near(r.coverage, .5); assert.equal(r.efficiency, null); assert.equal(r.laborPct, null);
  assert.deepEqual([...r.needs.get('ZZ')], ['lbs per case', 'cycles/hr (350L)', 'lbs/cycle (350L)']);
  const none = run([sheet({ created_at: at(D, '06:00'), submitted_at: at(D, '08:10'), times: ['07:00'], items: ['ZZ'] })]);
  assert.equal(none.efficiency, null); assert.equal(none.lbsPerHour, null);
});
test('press 4 has its own cycles per hour, 425L and 350L targets stay apart, typo codes borrow targets', () => {
  assert.equal(M.targetsFor(products.get('A1'), 4).cph, 9); assert.equal(M.targetsFor(products.get('A1'), 1).cph, 10); assert.equal(M.targetsFor(products.get('A1'), 2).cph, 8);
  assert.equal(M.findProduct(' a11 ', products).item_code, 'A1');
});
test('pounds sheets need no case weight; left-out and voided sheets do not count', () => {
  const s = sheet({ measurement_mode: 'Pounds', created_at: at(D, '06:00'), submitted_at: at(D, '07:10'), times: ['07:00'], q: [1800] });
  assert.equal(run([s]).pounds, 1800); assert.equal(run([s], 3, 1, D, new Map([[s.id, { excluded: true }]])).pallets, 0); assert.equal(run([{ ...s, void_state: 'Voided' }]).pallets, 0);
});
test('live shift: the finishing shift stays up through the overlap', () => {
  const c = t => M.currentShift(M.wall(at(D, t)));
  assert.deepEqual([c('06:29'), c('06:30'), c('14:29'), c('14:30'), c('22:30'), c('02:00')], [{ date: '2026-12-21', shift: 3 }, { date: D, shift: 1 }, { date: D, shift: 1 }, { date: D, shift: 2 }, { date: D, shift: 3 }, { date: '2026-12-21', shift: 3 }]);
});
test('daylight saving: plant clock is used in summer and winter', () => {
  assert.equal(M.clock(M.wall('2026-07-01T11:00:00Z')), '6:00 AM'); assert.equal(M.clock(M.wall('2026-12-01T12:00:00Z')), '6:00 AM');
  assert.equal(M.clock(M.wall('2026-12-01 12:00:00.123456+00')), '6:00 AM');
});
test('a matched typo passes its needs to the main product', () => {
  const p = M.toMap([{ item_code: 'A1', lbs_per_case: 25, cph_350: 8, fill_350: 500, labor_350: 4 }, { item_code: 'A11', same_as: 'A1' }], x => x.item_code);
  const s = [sheet({ press: 1, items: ['A11'], created_at: at(D, '06:00'), submitted_at: at(D, '07:10'), times: ['07:00'] })];
  assert.deepEqual(M.productMissing(p.get('A1'), M.rollUp(M.productUsage(s), p).get('A1')), ['cycles/hr 425L', 'lbs/cycle 425L', 'labor 425L']);
  assert.deepEqual([...M.pressShift(M.buildPallets(s, p, staff), 1, D, 1).needs.keys()], ['A1']);
});
test('two POs mixed on one press: no score while most pallets lack targets, a score once nearly all have them', () => {
  const mix = items => run([sheet({ created_at: at(D, '06:00'), submitted_at: at(D, '08:10'), times: ['07:00', '07:01', '07:30', '07:31'], items })]);
  const few = mix(['ZZ', 'A1', 'ZZ', 'ZZ']); assert.equal(few.efficiency, null); assert.equal(few.laborPct, null); assert.equal(few.buckets[1].efficiency, null);
  const most = mix(['A1', 'A1', 'A1', 'ZZ']); near(most.efficiency, .75 / 1.5); assert.equal(most.targetPounds, null);
});
test('runs: every product and PO stays visible after a changeover, split sheets join, order never changes', () => {
  const s = [
    sheet({ po: 'LTD-1', created_at: at(D, '06:00'), submitted_at: at(D, '07:05'), times: ['06:30', '07:00'] }),
    sheet({ po: 'ltd 1', created_at: at(D, '07:05'), submitted_at: at(D, '08:00'), times: ['07:30'] }),
    sheet({ po: '2', created_at: at(D, '08:00'), submitted_at: at(D, '09:10'), times: ['08:30', '09:00'], items: ['ZZ', 'ZZ'] }),
    sheet({ po: '2', created_at: at(D, '09:10'), submitted_at: at(D, '10:10'), times: ['09:30'], items: ['B2'] })];
  const r = run(s);
  assert.deepEqual(r.runs.map(x => [x.po, x.name, x.pallets, x.lbs, x.lbsMissing]), [['LTD-1', 'A1', 3, 3000, false], ['2', 'ZZ', 2, 0, true], ['2', 'B2', 1, 400, false]]);
  assert.equal(r.runs.reduce((a, x) => a + x.pallets, 0), r.pallets);
  assert.deepEqual(run(s.slice(0, 3)).runs.map(x => x.name), ['A1', 'ZZ'], 'earlier runs keep their place');
  const nine = r.buckets[3]; assert.deepEqual([...nine.parts.values()].map(x => [x.run, x.noTarget]), [[1, 1], [2, 0]]); assert.equal(nine.efficiency, null); near(nine.known, 400 / 2000);
});
test('runs: the colored parts of a bar add up to the hour, and a mixed PO is one run', () => {
  const r = run([sheet({ po: '1', created_at: at(D, '06:00'), submitted_at: at(D, '06:50'), times: ['06:30'] }), sheet({ po: '3', created_at: at(D, '06:31'), submitted_at: at(D, '07:00'), times: ['06:55'], items: ['B2'] })]);
  const b = r.buckets[0]; near([...b.parts.values()].reduce((a, x) => a + x.efficiency, 0), b.efficiency); assert.equal(b.parts.size, 2);
  const j = run([sheet({ po: '9', created_at: at(D, '06:00'), submitted_at: at(D, '07:00'), times: ['06:10', '06:20', '06:30', '06:40'], items: ['J1', 'J2', 'J3', 'J4'] })]);
  assert.equal(j.runs.length, 1); assert.equal(j.runs[0].items, 4);
});

test('sheets counted by the unit use lbs per unit, never lbs per case', () => {
  const go = p => { const s = sheet({ measurement_mode: 'Units', created_at: at(D, '06:00'), submitted_at: at(D, '07:10'), times: ['07:00'], q: [400] }); const b = M.buildPallets([s], M.toMap([{ item_code: 'A1', cph_350: 8, fill_350: 500, labor_350: 4, ...p }], x => x.item_code), new Map()); return M.pressShift(b, 3, D, 1); };
  const r = go({ lbs_per_case: 25, lbs_per_unit: 0.75 }); near(r.pounds, 300); assert.equal(r.units, 400); assert.equal(r.cases, 0);
  const none = go({ lbs_per_case: 25 }); assert.equal(none.pounds, 0); assert.equal(none.lbsMissing, 400); assert.ok([...none.needs.values()][0].has('lbs per unit'));
  const use = { modes: new Set(['Units']), presses: new Set() }; assert.deepEqual(M.productMissing({}, use), ['lbs per unit']); assert.deepEqual(M.productMissing({ lbs_per_unit: 1 }, use), []);
});

test('breaks and lunch come out of the hours, hour by hour and for the shift', () => {
  const T = ['07:00', '08:00', '09:00', '10:00', '11:00'], q = [160, 160, 160, 120, 80]; // 4,000 lb is one target hour; 9-10 lost 15 minutes and 10-11 lost 30
  const s = sheet({ created_at: at(D, '06:00'), submitted_at: at(D, '11:05'), times: T, q }), go = breaks => M.pressShift({ ...M.buildPallets([s], products, staff), breaks }, 3, D, 1);
  const br = (kind, t, minutes, o = {}) => ({ press: 3, shift: 1, shift_date: D, kind, minutes, started_at: at(D, t), ...o });
  const plain = go([]), r = go([br('Break', '09:15', 15), br('Lunch', '10:10', 30)]);
  near(plain.hours, 5); near(plain.efficiency, .85); assert.equal(plain.breakHours, 0);
  near(r.hours, 5 - 51 / 60); near(r.breakHours, 51 / 60); near(r.efficiency, 4.25 / 4.15); near(r.lbsPerHour, 17000 / 4.15); near(r.laborPct, 4.25 / 4.15); // 15 + 3 and 30 + 3
  const h9 = r.buckets[4], h8 = r.buckets[3]; assert.equal(M.clock(h9.a), '10:00 AM'); assert.deepEqual(h9.breaks, ['Lunch']); near(h9.hours, 27 / 60); near(h8.hours, 42 / 60); assert.deepEqual(h8.breaks, ['Break']);
  near(h9.efficiency, .75 / .45); near(plain.buckets[4].efficiency, .75);
  // split across two hours, and only what falls inside the press's hours
  const split = go([br('Break', '09:50', 15)]); near(split.buckets[3].hours, 50 / 60); near(split.buckets[4].hours, 52 / 60); near(split.hours, 5 - 18 / 60);
  near(go([br('Lunch', '11:30', 30)]).hours, 5); near(go([br('Lunch', '10:50', 30)]).hours, 5 - 10 / 60);
  // overlapping entries are not deducted twice; other presses, shifts and days do not count
  near(go([br('Break', '09:15', 15), br('Lunch', '09:20', 30)]).hours, 5 - 38 / 60);
  // lunch straight after the break: both in full, 18 + 33; close together is the same, in either order
  near(go([br('Break', '09:15', 15), br('Lunch', '09:30', 30)]).hours, 5 - 51 / 60); near(go([br('Lunch', '09:15', 30), br('Break', '09:45', 15)]).hours, 5 - 51 / 60); near(go([br('Break', '09:15', 15), br('Lunch', '09:32', 30)]).hours, 5 - 51 / 60);
  near(go([br('Break', '09:15', 15, { press: 2 }), br('Break', '09:15', 15, { shift: 2 }), br('Break', '09:15', 15, { shift_date: '2026-12-21' })]).hours, 5);
  // the 30-minute slot at the end of the shift can be all lunch
  const last = M.pressShift({ ...M.buildPallets([sheet({ created_at: at(D, '13:00'), submitted_at: at(D, '14:29'), times: ['13:59', '14:29'] })], products, staff), breaks: [br('Lunch', '14:00', 30)] }, 3, D, 1);
  assert.ok(last.buckets.every(b => b.efficiency === null || Number.isFinite(b.efficiency))); assert.equal(last.buckets.at(-1).hours, 0);
});

test('shifts assigned in the app are used unless the dashboard has its own', () => {
  const mine = M.toMap([{ name_key: 'ann', name: 'Ann', shift: null, same_as: null }, { name_key: 'bob', name: 'Bob', shift: 3 }, { name_key: 'bobb', name: 'Bobb', same_as: 'bob' }, { name_key: 'dee', name: 'Dee', shift: null }], e => e.name_key);
  const m = M.withAppShifts(mine, [{ name: 'Ann', shift: 2, names: ['Ann', 'Annn', 'Dee', 'Pat'] }, { name: 'Bob', shift: 1, names: ['Bob', 'Bobb', 'Pat'] }, { name: 'New  Hire', shift: 1, names: [] }, { name: 'Dee', shift: 3, names: [] }]);
  assert.equal(m.get('ann').shift, 2); assert.equal(m.get('ann').app, true); assert.equal(m.get('annn').shift, 2, 'a typo saved from the same login');
  assert.equal(m.get('bob').shift, 3, 'set here wins'); assert.equal(m.get('bob').app, undefined); assert.equal(m.get('bobb').shift, undefined, 'still matched to Bob');
  assert.equal(m.get('new hire').shift, 1); assert.equal(m.get('dee').shift, 3, 'her own login beats a name typed on another one'); assert.equal(m.get('pat'), undefined, 'typed on two logins with different shifts: the clock decides');
  assert.equal(mine.get('ann').shift, null, 'the saved list is not changed'); assert.equal(M.withAppShifts(mine, undefined).size, 4);
  const s = sheet({ employee: 'Ann', created_at: at(D, '14:05'), submitted_at: at(D, '15:00'), times: ['14:10', '14:20'] }); // the overlap
  assert.equal(M.buildPallets([s], products, m).info[0].shift, 2); assert.equal(M.buildPallets([{ ...s, employee: 'New Hire' }], products, m).info[0].shift, 1);
});

test('the presses are worked out the same on a tablet with an older browser', async () => {
  const s = sheet({ created_at: at(D, '07:00'), submitted_at: at(D, '09:00'), times: ['07:30', '08:30'] }), draw = () => JSON.stringify(M.pressShift({ ...M.buildPallets([s], products, new Map()), breaks: [{ press: s.press, shift: 1, shift_date: D, kind: 'Break', minutes: 15, started_at: at(D, '08:00') }] }, s.press, D, 1));
  const want = draw(), gone = ['at', 'findLast', 'findLastIndex', 'toSorted', 'toReversed', 'toSpliced', 'with'], kept = gone.map(k => [k, Array.prototype[k]]);
  let got; try { for (const k of gone) delete Array.prototype[k]; got = draw(); } finally { for (const [k, f] of kept) if (f) Object.defineProperty(Array.prototype, k, { value: f, writable: true, configurable: true, enumerable: false }); }
  assert.equal(got, want); assert.equal(JSON.parse(got).pallets, 2);
});

test('on an open sheet a pallet counts once its finished cases are in, not when its ID is typed', () => {
  const s = sheet({ status: 'Draft', created_at: at(D, '07:00'), submitted_at: null, updated_at: at(D, '10:00'), times: ['08:00', '08:10', '08:20'] });
  s.finished[1].full_cases = null; s.finished[2].full_cases = null;
  const r = run([s]); assert.equal(r.pallets, 1); assert.equal(r.pounds, 1000); near(r.hours, 1);
  s.finished[1].full_cases = 0; assert.equal(run([s]).pallets, 2, 'zero is an entry');
  s.finished[1].full_cases = null; s.status = 'Completed'; s.submitted_at = at(D, '10:00'); assert.equal(run([s]).pallets, 3, 'submitted sheets are unchanged');
});
test('the board says 5 minutes while sheets are being saved and 30 when it is quiet', () => {
  const now = M.wall(at(D, '12:00')); assert.equal(M.refreshEvery([{ updated_at: at(D, '11:30') }], now), 5); assert.equal(M.refreshEvery([{ updated_at: at(D, '11:10') }], now), 30); assert.equal(M.refreshEvery([], now), 30);
});

// In these, 160 cases of A1 on press 3 are 4,000 lb: exactly one hour at target.
test('opening the sheet late does not raise the score', () => {
  const go = open => run([sheet({ created_at: at(D, open), submitted_at: at(D, '09:10'), times: ['08:00', '09:00'], q: [160, 160] })]);
  for (const open of ['07:00', '07:30', '07:50', '07:59', '08:00', '08:05']) near(go(open).efficiency, 1);
  near(go('06:30').efficiency, .8); // two target hours in two and a half: a slow first pallet still counts in full
  near(run([sheet({ created_at: at(D, '07:30'), submitted_at: at(D, '11:10'), times: ['08:00', '11:00'], items: ['ZZ', 'ZZ'] })]).hours, 3.5); // no target: as opened
});
test('a press running faster than target keeps its score above 100%, first pallet included', () => {
  const go = (open, times = ['08:00', '08:50', '09:40']) => run([sheet({ created_at: at(D, open), submitted_at: at(D, '10:10'), times, q: times.map(() => 160) })]).efficiency; // an hour of work every 50 minutes
  for (const open of ['07:10', '07:30', '07:59', '08:00', '08:05']) near(go(open), 1.2);
  near(go('07:50', ['08:00', '08:01', '08:02']), 3 / (42 / 60)); // times caught up from paper say nothing about pace: the first pallet gets 150% at most
});
test('the hour in progress is measured on the time worked so far', () => {
  const s = sheet({ status: 'Draft', created_at: at(D, '07:00'), submitted_at: null, updated_at: at(D, '08:30'), times: ['07:20', '07:40', '08:00', '08:20'], q: Array(4).fill(160 / 3) }); // 20-minute pallets, on pace
  const hour = (now, extra = {}, x = s) => M.pressShift({ ...M.buildPallets([x], products, staff), ...extra }, 3, D, 1, M.wall(at(D, now))).buckets[2];
  const b = hour('08:20'); assert.equal(b.now, true); near(b.efficiency, 1); near(b.lbsPerHour, 4000); near([...b.parts.values()][0].efficiency, 1); // 7:40 to 8:20
  near(hour('08:50').efficiency, 40 / 70); // stopped since 8:20: it falls
  near(hour('08:50', { asOf: M.wall(at(D, '08:20')) }).efficiency, 1); // nothing was read after 8:20, so nothing is held against the press
  near(hour('09:30').efficiency, 40 / 60); // once the hour is over it is a full hour again
  const slow = { ...s, incoming: s.incoming.slice(0, 2), finished: [s.finished[0], { ...s.finished[1], completion_time: '08:05:00' }] };
  near(hour('08:05', {}, slow).efficiency, 1); // finished 5 minutes into the hour, 20 minutes of work: not 400%
  near(hour('08:35', { breaks: [{ press: 3, shift: 1, shift_date: D, kind: 'Break', minutes: 12, started_at: at(D, '08:20') }] }).efficiency, 1); // 15 minutes of break come out
});
test('work before the start or after the end of a shift stretches the first or last bar', () => {
  const late = run([sheet({ created_at: at(D, '12:50'), submitted_at: at(D, '15:55'), times: ['13:50', '14:50', '15:50'], q: [160, 160, 160] })]), last = late.buckets[8];
  assert.equal(late.buckets.length, 9); assert.equal(M.clock(last.b), '3:50 PM'); near(last.hours, 11 / 6); near(last.efficiency, 2 / (11 / 6));
  const early = run([sheet({ created_at: at(D, '05:00'), submitted_at: at(D, '06:40'), times: ['05:45', '06:30'], q: [120, 120] })]), first = early.buckets[0];
  assert.equal(M.clock(first.a), '5:00 AM'); near(first.hours, 2); near(first.efficiency, .75);
  const lunch = M.pressShift({ ...M.buildPallets([sheet({ created_at: at(D, '12:50'), submitted_at: at(D, '15:55'), times: ['13:50', '15:50'], q: [160, 160] })], products, staff), breaks: [{ press: 3, shift: 1, shift_date: D, kind: 'Break', minutes: 15, started_at: at(D, '14:40') }] }, 3, D, 1).buckets[8];
  near(lunch.hours, 11 / 6 - .3); assert.deepEqual(lunch.breaks, ['Break']);
});
test('a quantity far above the usual for its item is marked, and still counted', () => {
  const T = ['07:00', '08:00', '09:00', '10:00', '11:00'], go = q => run([sheet({ created_at: at(D, '06:00'), submitted_at: at(D, '11:10'), times: T, q })]);
  const r = go([160, 160, 1600, 160, 40]); assert.ok(r.flags.has('quantity')); assert.equal(r.pounds, 53000);
  assert.equal(go([160, 160, 400, 160, 40]).flags.has('quantity'), false, 'a big or a part pallet is fine');
});
test('the same pallet entered twice is marked on both sheets', () => {
  const s = (id, o = {}) => { const x = sheet({ created_at: at(D, '06:00'), submitted_at: at(D, '07:10'), times: ['07:00'], q: [160], ...o }); x.incoming[0].pallet_id = id; return x; };
  const marks = (a, b, ov) => M.buildPallets([a, b], products, staff, ov).info.map(r => r.flags.has('duplicate'));
  assert.deepEqual(marks(s('LP-1001'), s('lp 1001')), [true, true]);
  assert.deepEqual(marks(s('LP-1001'), s('LP-1001', { q: [80] })), [false, false], 'a pallet split over two sheets');
  assert.deepEqual(marks(s('LP-1001'), s('LP-1001', { items: ['B2'] })), [false, false]);
  assert.deepEqual(marks(s('1'), s('1')), [false, false], 'pallets numbered 1, 2, 3 on every sheet');
  const a = s('LP-1001'), b = s('LP-1001'); assert.deepEqual(marks(a, b, new Map([[b.id, { excluded: true }]])), [false, false], 'one of them left out');
});
test('a score no press can reach is marked', () => {
  const go = q => run([sheet({ created_at: at(D, '06:00'), submitted_at: at(D, '08:10'), times: ['07:00', '08:00'], q: [160, q] })]).flags.has('high');
  assert.equal(go(1600), true); assert.equal(go(200), false);
});

test('the live header adds up all presses for this shift, the day so far and the shift before', () => {
  const Y = '2026-12-21', s = (press, employee, date, from, times) => sheet({ press, employee, created_at: at(date, from), submitted_at: at(date, times[times.length - 1]), times });
  const b = M.buildPallets([s(3, 'Ann', D, '07:00', ['08:00', '09:00']), s(1, 'Ann', D, '07:00', ['08:00']), s(3, 'Bob', D, '15:00', ['16:00']), s(3, 'Bob', Y, '15:00', ['16:00', '17:00'])], products, staff);
  const x = M.liveTotals(b, M.wall(at(D, '18:00')));
  assert.deepEqual([x.shift.shift, x.shift.pounds, x.shift.pallets], [2, 1000, 1]); assert.deepEqual([x.day.date, x.day.pounds, x.day.pallets], [D, 4000, 4]); assert.deepEqual([x.past.shift, x.past.pounds], [1, 3000]);
  const night = M.liveTotals(b, M.wall(at('2026-12-23', '02:00'))); assert.deepEqual([night.shift.shift, night.shift.date, night.day.pounds, night.past.shift], [3, D, 4000, 2], 'after midnight it is still the same production day');
  const first = M.liveTotals(b, M.wall(at(D, '09:30'))); assert.deepEqual([first.past.date, first.past.shift, first.past.pounds, first.shift.pallets], [Y, 3, 0, 3]);
});

test('charts in pounds and cycles: a bar over its target is the hour efficiency, and mixed hours use the target of the mix', () => {
  const r = run([sheet({ created_at: at(D, '07:00'), submitted_at: at(D, '10:00'), times: ['07:30', '07:50', '08:20', '08:40'], items: ['A1', 'A1', 'A1', 'B2'] })]);
  const [e, l, c] = ['eff', 'lbs', 'cyc'].map(v => M.hourBars(r, v)); // A1: 1,000 lb a pallet, 8 x 500. B2: 400 lb, 5 x 400.
  assert.equal(l.hours[1].value, 2000); assert.equal(l.hours[1].own, 4000); assert.equal(c.hours[1].value, 4); assert.equal(c.hours[1].own, 8);
  near(l.hours[2].own / (1400 / (0.25 + 0.2)), 1); near(c.hours[2].own, 3 / (0.25 + 0.2)); assert.equal(l.target, null, 'no single target'); assert.equal(l.hours[2].parts.length, 2);
  for (const v of [l, c]) for (const i of [1, 2]) near(v.hours[i].value / v.hours[i].own, r.buckets[i].efficiency);
  near(e.hours[2].height, r.buckets[2].efficiency); assert.equal(l.hours[0].line, 4000, 'the line starts with the first target'); assert.equal(l.hours[5].line, l.hours[2].own, 'and carries on'); assert.equal(l.hours[5].own, null);
});
test('charts: pallets without a target or a weight are drawn as open, never as a score', () => {
  const r = run([sheet({ created_at: at(D, '07:00'), submitted_at: at(D, '08:00'), times: ['07:20', '07:40'], items: ['A1', 'ZZ'] })]);
  for (const v of ['eff', 'lbs', 'cyc']) { const h = M.hourBars(r, v).hours[1]; assert.deepEqual(h.parts.map(p => p.open), [false, true]); assert.equal(h.b.efficiency, null); assert.ok(h.parts[1].size > 0); }
  const none = M.hourBars(run([]), 'lbs'); assert.equal(none.hours.length, 9); assert.ok(none.top >= 1 && none.hours.every(h => h.line === null));
});

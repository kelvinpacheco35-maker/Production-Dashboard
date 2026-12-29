// All dashboard maths. No DOM and no network, so the same file runs in the browser and in the tests.
// Times are "wall minutes": minutes on the plant's own clock, counted from 1970-01-01 00:00 local.
export const TZ = 'America/Chicago';
export const PRESSES = [
  { press: 1, vessel: 425 }, { press: 2, vessel: 350 },
  { press: 3, vessel: 350 }, { press: 4, vessel: 425 },
];
export const SHIFTS = {
  1: { name: '1st shift', start: 6 * 60, end: 14.5 * 60, label: '6:00 AM – 2:30 PM' },
  2: { name: '2nd shift', start: 14 * 60, end: 22.5 * 60, label: '2:00 PM – 10:30 PM' },
  3: { name: '3rd shift', start: 22 * 60, end: 30.5 * 60, label: '10:00 PM – 6:30 AM' },
};
const DAY = 1440;
const MIN_COVERAGE = 0.75; // below this share of pallets with targets, a press gets no percentages
const HIGH = 1.5; // a shift score above this is marked: usually a wrong quantity, time or target
const GRACE = 90; // minutes an operator may start early or stay late before the clock decides the shift

const fmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
export function wall(ts) {
  if (!ts) return null;
  const d = new Date(typeof ts === 'string' ? ts.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00') : ts);
  if (Number.isNaN(d.getTime())) return null;
  const p = Object.fromEntries(fmt.formatToParts(d).map(x => [x.type, +x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 60000;
}
export const dateToWall = iso => Date.parse(iso + 'T00:00:00Z') / 60000;
export const wallToDate = w => new Date(Math.floor(w / DAY) * DAY * 60000).toISOString().slice(0, 10);
export const addDays = (iso, n) => wallToDate(dateToWall(iso) + n * DAY);
export function clock(w) {
  const m = ((Math.round(w) % DAY) + DAY) % DAY, h = Math.floor(m / 60);
  return `${h % 12 || 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
export const itemKey = s => String(s ?? '').toUpperCase().replace(/\s+/g, '');
export const personKey = s => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const num = x => (x === null || x === undefined || x === '' || Number.isNaN(+x) ? null : +x);
// How a sheet counts: 'lb', 'units' or 'cases' (older sheets without a mode are cases).
export const unitWord = mode => (mode === 'Pounds' ? 'lb' : mode === 'Units' ? 'units' : 'cases');
// Array.prototype.at is missing on tablets with a browser from before mid-2021.
const lastOf = a => (a && a.length ? a[a.length - 1] : undefined);
const plain = s => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const pos = x => { const n = num(x); return n !== null && n > 0 ? n : null; };

// ---------- 1. When was each pallet completed? ----------
// Sheets store a clock time without a date, and AM/PM is sometimes mistyped (11:43 PM for 11:43 AM).
// The sheet's own created/submitted stamps say when it was really open, so we pick the reading that fits.
export function resolveTimes(sheet) {
  const open = wall(sheet.created_at);
  let close = wall(sheet.submitted_at) ?? wall(sheet.updated_at) ?? open;
  close = Math.max(open, Math.min(close, open + 14 * 60));
  const lo = open - 4 * 60, hi = close + 20, base = Math.floor(open / DAY) * DAY;
  const away = t => (t < lo ? lo - t : t > hi ? t - hi : 0);
  return (sheet.finished || []).map(f => {
    if (!f.completion_time) return { t: null, flag: 'missing' };
    const [h, m] = f.completion_time.split(':').map(Number), typed = h * 60 + m;
    const pick = v => [-1, 0, 1].map(d => base + d * DAY + v)
      .sort((a, b) => away(a) - away(b) || Math.abs(a - open) - Math.abs(b - open))[0];
    const a = pick(typed);
    if (!away(a)) return { t: a, flag: null };
    const b = pick((typed + 720) % DAY);
    if (!away(b)) return { t: b, flag: 'ampm', typed: base + typed };
    if (a < lo && open - a <= 9 * 60) return { t: a, flag: null }; // paper caught up later in the same shift
    return { t: a, flag: 'doubt' };
  });
}

// ---------- 2. Which shift does a sheet belong to? ----------
export const shiftStart = (date, s) => dateToWall(date) + SHIFTS[s].start;
export const shiftEnd = (date, s) => dateToWall(date) + SHIFTS[s].end;
function nearest(t, s) {
  const day = wallToDate(t);
  return [-1, 0, 1].map(n => {
    const date = addDays(day, n), a = shiftStart(date, s), b = shiftEnd(date, s);
    return { date, shift: s, gap: t < a ? a - t : t > b ? t - b : 0 };
  }).sort((x, y) => x.gap - y.gap)[0];
}
export function clockShift(t) {
  // Splits each 30-minute overlap down the middle. Only used when the operator has no assigned shift.
  const m = ((t % DAY) + DAY) % DAY, day = wallToDate(t);
  if (m >= 375 && m < 855) return { date: day, shift: 1 };
  if (m >= 855 && m < 1335) return { date: day, shift: 2 };
  return { date: m < 375 ? addDays(day, -1) : day, shift: 3 };
}
const median = a => { const s = [...a].sort((x, y) => x - y), i = s.length >> 1; return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };

export function findPerson(name, employees) {
  let e = employees.get(personKey(name)), hops = 0;
  while (e?.same_as && hops++ < 5) e = employees.get(personKey(e.same_as)) || e;
  return e || null;
}
// Shifts assigned in the reconciliation app's Manage users, added to the names on the sheets. A shift or a match set
// here wins. People are found by their name, then by any other name typed on sheets saved from their login.
export function withAppShifts(employees, people) {
  const out = new Map(employees), own = new Map(), typed = new Map();
  for (const p of people || []) {
    own.set(personKey(p.name), own.has(personKey(p.name)) && own.get(personKey(p.name)) !== +p.shift ? null : +p.shift);
    for (const n of p.names || []) { const k = personKey(n); typed.set(k, typed.has(k) && typed.get(k) !== +p.shift ? null : +p.shift); }
  }
  for (const k of new Set([...own.keys(), ...typed.keys()])) {
    const shift = own.has(k) ? own.get(k) : typed.get(k), e = out.get(k);
    if (!shift || e?.shift || e?.same_as) continue;
    const name = (people.find(p => personKey(p.name) === k) || {}).name || people.flatMap(p => p.names || []).find(n => personKey(n) === k);
    out.set(k, { name_key: k, name, same_as: null, verified: false, ...e, shift, app: true });
  }
  return out;
}
export function placeSheet(sheet, times, employees, override) {
  const known = times.map(x => x.t).filter(x => x !== null);
  const mid = known.length ? median(known) : wall(sheet.created_at);
  const person = findPerson(sheet.employee, employees), assigned = +person?.shift || null;
  if (override?.shift) { const n = nearest(mid, +override.shift); return { date: n.date, shift: n.shift, how: 'override', person }; }
  if (!assigned) return { ...clockShift(mid), how: 'unassigned', person };
  const n = nearest(mid, assigned);
  if (n.gap > GRACE) return { ...clockShift(mid), how: 'outside', person };
  return { date: n.date, shift: n.shift, how: 'assigned', person };
}

// ---------- 3. Product targets ----------
export function findProduct(code, products) {
  let p = products.get(itemKey(code)), hops = 0;
  while (p?.same_as && hops++ < 5) p = products.get(itemKey(p.same_as)) || p;
  return p || null;
}
export function targetsFor(product, press) {
  const v = PRESSES[press - 1]?.vessel;
  if (!product || !v) return { cph: null, fill: null, labor: null };
  return {
    cph: (press === 4 ? pos(product.cph_press4) : null) ?? pos(product[`cph_${v}`]),
    fill: pos(product[`fill_${v}`]), labor: pos(product[`labor_${v}`]),
  };
}

// ---------- 4. Flatten every sheet into pallets ----------
export function buildPallets(sheets, products, employees, overrides = new Map()) {
  const pallets = [], info = [];
  for (const s of sheets) {
    const o = overrides.get(s.id);
    const times = resolveTimes(s), place = placeSheet(s, times, employees, o);
    const excluded = !!o?.excluded || s.void_state === 'Voided';
    const rec = { sheet: s, ...place, excluded, flags: new Set(), pallets: 0, qty: 0, lbs: 0, lbsMissing: false, waiting: 0 };
    if (place.how === 'unassigned') rec.flags.add('unassigned');
    if (place.how === 'outside') rec.flags.add('outside');
    if (!pos(s.headcount)) rec.flags.add('headcount');
    if (!s.press) rec.flags.add('press');
    const lastKnown = Math.max(...times.map(x => x.t ?? -Infinity));
    (s.incoming || []).forEach((inc, i) => {
      const q = num(inc.cases_received);
      let { t, flag } = times[i] || { t: null, flag: 'missing' };
      if (t === null && s.status === 'Completed') t = Number.isFinite(lastKnown) ? lastKnown : wall(s.submitted_at) ?? wall(s.updated_at);
      // The app stamps the time when the pallet ID is typed, which can be before the pallet is done. On an open sheet it
      // counts once its finished cases are in too. A submitted sheet always has them.
      const typed = s.finished?.[i]?.full_cases;
      if (t === null || q === null || (s.status === 'Draft' && (typed === null || typed === undefined || typed === ''))) { rec.waiting++; return; }
      if (flag) rec.flags.add(flag);
      const product = findProduct(inc.item_code, products), tg = targetsFor(product, s.press);
      const per = s.measurement_mode === 'Pounds' ? 1 : pos(s.measurement_mode === 'Units' ? product?.lbs_per_unit : product?.lbs_per_case);
      const lbs = per === null ? null : q * per;
      if (lbs === null) { rec.flags.add('lbs'); rec.lbsMissing = true; }
      if (!tg.cph || !tg.fill) rec.flags.add('targets');
      rec.pallets++; rec.qty += q; rec.lbs += lbs ?? 0;
      if (!excluded && s.press) pallets.push({
        sheet: s, rec, row: i, marks: [], person: place.person, press: s.press, date: place.date, shift: place.shift, t, flag, qty: q, mode: s.measurement_mode,
        item: inc.item_code, pallet: inc.pallet_id, product, lbs, ...tg, heads: pos(s.headcount),
      });
    });
    rec.first = Math.min(...times.map(x => x.t ?? Infinity)); rec.last = lastKnown;
    info.push(rec);
  }
  markDoubts(pallets);
  return { pallets, info };
}
// Marks entries that are probably mistakes. They still count: a person decides, by correcting or leaving out the sheet.
function markDoubts(pallets) {
  const groups = key => { const m = new Map(); for (const p of pallets) { const k = key(p); if (!k) continue; if (!m.has(k)) m.set(k, []); m.get(k).push(p); } return m.values(); };
  const mark = (p, flag) => { p.marks.push(flag); p.rec.flags.add(flag); };
  // More than three times the usual pallet of that item, once there are enough pallets to know what is usual.
  for (const list of groups(p => `${itemKey(p.item)}|${unitWord(p.mode)}`)) {
    if (list.length < 5) continue;
    const usual = median(list.map(p => p.qty)); for (const p of list) if (usual > 0 && p.qty > 3 * usual) mark(p, 'quantity');
  }
  // The same pallet ID, item and quantity twice. Short IDs (1, 2, 3...) start over on every sheet, so they say nothing.
  for (const list of groups(p => { const id = plain(p.pallet); return id.length >= 4 && `${id}|${itemKey(p.item)}|${p.qty}`; })) if (list.length > 1) for (const p of list) mark(p, 'duplicate');
}

// Minutes between refreshes, by the same rule as the server's timer (006_pace.sql).
export const refreshEvery = (sheets, now) => (sheets.some(s => wall(s.updated_at) > now - 45) ? 5 : 30);

// ---------- Runs ----------
// One run = one product on one PO, even when it is split over several sheets.
// A PO with more than three products (mixed juice loads) counts as a single run.
const productName = p => p.product?.description || p.product?.item_code || itemKey(p.item) || '';
export function splitRuns(list) {
  const kinds = new Map();
  for (const p of list) { const k = plain(p.sheet.po); if (!kinds.has(k)) kinds.set(k, new Set()); kinds.get(k).add(productName(p)); }
  const runs = new Map();
  for (const p of list) { // list is in time order, so runs keep their order (and color) as new ones start
    const po = plain(p.sheet.po), many = kinds.get(po).size > 3, key = `${po}|${many ? '*' : productName(p)}`;
    let r = runs.get(key);
    if (!r) runs.set(key, r = { index: runs.size, name: productName(p), items: many ? kinds.get(po).size : 1, named: !!p.product?.description, po: String(p.sheet.po ?? '').trim(), customer: p.product?.customer || String(p.sheet.customer ?? '').trim(), pallets: 0, qty: 0, lbs: 0, lbsMissing: false, covered: 0, first: p.t, last: p.t, mode: p.mode });
    r.pallets++; r.qty += p.qty; r.lbs += p.lbs ?? 0; r.last = p.t;
    if (p.lbs === null) r.lbsMissing = true;
    if (p.lbs !== null && p.cph && p.fill) r.covered++;
    p.run = r.index;
  }
  return [...runs.values()];
}

// ---------- 5. One press, one shift ----------
// Hours counted: first sheet opened to last completed pallet, less the breaks and lunch recorded in that time.
// A sheet is often opened after its first pallet was started, so that pallet never counts as
// faster than the press ran for the rest of the shift (or than its target, if the press ran slower or has nothing else yet).
// Breaks and lunch the press recorded for the shift, as [from, to] wall minutes without overlaps.
// Each one is deducted with a few minutes on top, to leave and come back. Two taken back to back both get them.
const BREAK_ALLOWANCE = 3;
export function breakTimes(breaks, press, date, shift) {
  const rows = (breaks || []).filter(x => +x.press === press && +x.shift === shift && x.shift_date === date)
    .map(x => { const a = wall(x.started_at); return { kind: x.kind, a, b: a + +x.minutes }; }).filter(x => x.b > x.a).sort((x, y) => x.a - y.a);
  const spans = [];
  let ended = -Infinity;
  for (const r of rows) {
    const last = lastOf(spans), end = r.b + BREAK_ALLOWANCE;
    if (!last || r.a > last[1]) spans.push([r.a, end]);
    else last[1] = Math.max(last[1], r.a >= ended ? last[1] + (end - r.a) : end); // only entries that truly overlap share minutes
    ended = Math.max(ended, r.b);
  }
  return { rows, spans };
}
const onBreak = (spans, a, b) => spans.reduce((n, [x, y]) => n + Math.max(0, Math.min(b, y) - Math.max(a, x)), 0);

export function pressShift({ pallets, info, breaks, asOf }, press, date, shift, now = Infinity) {
  const A = shiftStart(date, shift), B = shiftEnd(date, shift);
  const { rows, spans } = breakTimes(breaks, press, date, shift), worked = (a, b) => Math.max(0, b - a - onBreak(spans, a, b)) / 60;
  const list = pallets.filter(p => p.press === press && p.date === date && p.shift === shift).sort((a, b) => a.t - b.t);
  const mine = info.filter(r => r.sheet.press === press && r.date === date && r.shift === shift && !r.excluded);
  const out = {
    press, vessel: PRESSES[press - 1].vessel, date, shift, pallets: list.length, cases: 0, units: 0, pounds: 0, lbsMissing: 0,
    start: null, end: null, hours: 0, lbsPerHour: null, cyclesPerHour: null, efficiency: null, laborPct: null,
    targetLbsPerHour: null, targetCyclesPerHour: null, targetPounds: null, laborEstimated: false, coverage: null,
    flags: new Set(), needs: new Map(), buckets: makeBuckets(A, B), latest: null, over: now >= B, runs: [], breaks: rows, breakHours: 0,
  };
  const open = mine.filter(r => r.sheet.status === 'Draft').sort((a, b) => wall(b.sheet.created_at) - wall(a.sheet.created_at))[0];
  const newest = open || [...mine].sort((a, b) => wall(b.sheet.created_at) - wall(a.sheet.created_at))[0];
  if (newest) out.latest = { ...pick(newest.sheet, ['customer', 'po', 'headcount', 'employee']), item: lastOf(newest.sheet.incoming)?.item_code, open: newest === open, person: newest.person };
  const measure = b => { b.hours = worked(b.a, b.b); b.breaks = [...new Set(rows.filter(r => r.a < b.b && r.b > b.a).map(r => r.kind))]; };
  out.buckets.forEach(measure);
  if (!list.length) return out;

  out.runs = splitRuns(list);
  const first = list[0], run = Math.min(...mine.map(r => wall(r.sheet.created_at)));
  let start = run;
  if (targetHours(first)) {
    let target = 0, took = 0;
    list.slice(1).forEach((p, i) => { if (targetHours(p) !== null) { target += targetHours(p); took += worked(list[i].t, p.t); } });
    const pace = took > 0 ? Math.min(HIGH, Math.max(1, target / took)) : 1;
    start = Math.min(run, first.t - targetHours(first) / pace * 60);
  }
  else if (run >= first.t) start = first.t - (list.length > 1 ? median(list.slice(1).map((p, i) => p.t - list[i].t)) : 0); // opened after its first pallet came out
  if (first.t > A) start = Math.max(start, A);
  out.start = start; out.end = lastOf(list).t; out.hours = worked(start, out.end); out.breakHours = (out.end - start) / 60 - out.hours;

  // Work before the start or after the end of the shift belongs to the first or last bar, so that bar covers its time too.
  const early = out.buckets[0], late = lastOf(out.buckets);
  if (first.t < A) { early.a = Math.min(A, start); measure(early); }
  if (out.end > B) { late.b = out.end; measure(late); }

  let prev = start, tgtH = 0, covH = 0, covLb = 0, cycles = 0, tgtLab = 0, actLab = 0;
  for (const p of list) {
    const h = worked(prev, p.t), before = prev; prev = Math.max(prev, p.t);
    if (p.mode === 'Units') out.units += p.qty; else if (p.mode !== 'Pounds') out.cases += p.qty;
    if (p.lbs === null) { out.lbsMissing += p.qty; need(out, p, p.mode === 'Units' ? 'lbs per unit' : 'lbs per case'); } else out.pounds += p.lbs;
    const b = out.buckets.find(x => p.t < x.b) || lastOf(out.buckets);
    if (!b.parts.has(p.run)) b.parts.set(p.run, { run: p.run, tgtH: 0, noTarget: 0, efficiency: 0, lbs: 0, cycles: 0, openLbs: 0, noLbs: 0 });
    const part = b.parts.get(p.run);
    if (!b.pallets) b.from = targetHours(p) ? Math.min(b.a, Math.max(before, p.t - targetHours(p) * 60)) : null; // when the hour's first pallet was started
    b.pallets++; b.lbs += p.lbs ?? 0; if (p.lbs === null) b.missing = true; b.modes.add(p.mode); b.qty += p.qty;
    if (targetHours(p) !== null) {
      const th = targetHours(p), heads = p.heads ?? p.labor;
      tgtH += th; covH += h; covLb += p.lbs; cycles += p.lbs / p.fill;
      b.covered++; b.tgtH += th; part.tgtH += th; part.lbs += p.lbs; part.cycles += p.lbs / p.fill; b.cycles += p.lbs / p.fill; b.covLb += p.lbs;
      if (p.labor && heads) {
        tgtLab += th * p.labor; actLab += h * heads; b.tgtLab += th * p.labor; b.heads.push(heads);
        if (!p.heads) { out.laborEstimated = true; b.laborEstimated = true; }
      } else if (!p.labor) need(out, p, 'labor target');
    } else {
      part.noTarget++; if (p.lbs === null) part.noLbs++; else part.openLbs += p.lbs;
      if (!p.cph) need(out, p, `cycles/hr (${out.vessel}L)`);
      if (!p.fill) need(out, p, `lbs/cycle (${out.vessel}L)`);
    }
    if (p.flag) out.flags.add(p.flag);
  }
  if (out.hours > 0 && !(out.lbsMissing && !out.pounds)) out.lbsPerHour = out.pounds / out.hours;
  out.coverage = out.pallets ? list.filter(p => targetHours(p) !== null).length / list.length : null;
  if (tgtH > 0 && out.coverage >= MIN_COVERAGE) {
    out.targetLbsPerHour = covLb / tgtH; out.targetCyclesPerHour = cycles / tgtH;
    if (covH > 0) { out.efficiency = tgtH / covH; out.cyclesPerHour = cycles / covH; if (out.efficiency > HIGH) out.flags.add('high'); }
    if (out.coverage === 1) out.targetPounds = out.targetLbsPerHour * out.hours;
  }
  if (actLab > 0 && out.coverage >= MIN_COVERAGE) out.laborPct = tgtLab / actLab;
  const seen = Math.min(now, Math.max(asOf ?? Infinity, out.end)); // later than the last refresh nothing is known yet
  for (const b of out.buckets) {
    b.now = now >= b.a && now < b.b; b.future = now < b.a;
    // The hour in progress: from the start of its first pallet until now. Without a target that start is unknown, so at least 15 minutes.
    if (b.now && b.pallets) b.hours = b.from === null ? Math.max(.25, worked(b.a, seen)) : worked(b.from, seen);
    const h = b.hours;
    if (!(h > 0)) continue; // the whole slot was a break
    for (const x of b.parts.values()) x.efficiency = x.tgtH / h; // each run's share of the hour's bar
    b.known = b.tgtH / h;
    b.lbsPerHour = b.pallets && !(b.missing && !b.lbs) ? b.lbs / h : null;
    if (b.tgtH > 0 && b.covered === b.pallets) { // a half-covered hour would look worse than it was
      b.target = b.covLb / b.tgtH; b.efficiency = b.tgtH / h; b.cyclesPerHour = b.cycles / h; b.targetCycles = b.cycles / b.tgtH;
      if (b.heads.length) b.laborPct = b.tgtLab / (h * (b.heads.reduce((x, y) => x + y, 0) / b.heads.length));
    }
  }
  for (const r of mine) for (const f of r.flags) out.flags.add(f);
  return out;
}
// What the hourly bars show: 'eff' (share of target), 'lbs' (pounds per hour) or 'cyc' (cycles per hour, estimated).
// A bar ÷ its target is the hour's efficiency in all three. An hour with two products has the target of that mix; an hour
// without one of its own takes the target of the hour before it, so the line runs across the shift.
export const OPEN_SHARE = 0.3; // pallets that cannot be measured yet are drawn at this share of the target
export function hourBars(r, view) {
  const key = { lbs: 'target', cyc: 'targetCycles' }[view], all = { lbs: r.targetLbsPerHour, cyc: r.targetCyclesPerHour }[view];
  const known = key ? r.buckets.map(b => b[key]).filter(x => x > 0) : [1];
  const seen = r.buckets.map(b => (b.hours > 0 ? (view === 'lbs' ? b.lbs / b.hours : view === 'cyc' ? b.cycles / b.hours : b.known) : 0));
  const ref = Math.max(...known, all || 0) || Math.max(...seen) || 1;
  let line = known[0] ?? all ?? null;
  const hours = r.buckets.map((b, i) => {
    const h = b.hours, own = key ? b[key] : 1, parts = []; if (own > 0) line = own;
    if (h > 0) for (const x of [...b.parts.values()].sort((p, q) => p.run - q.run)) {
      const size = view === 'lbs' ? x.lbs / h : view === 'cyc' ? x.cycles / h : x.efficiency;
      if (size > 0) parts.push({ run: x.run, size, open: false });
    }
    if (h > 0) {
      const lacking = [...b.parts.values()].filter(x => x.noTarget).sort((p, q) => p.run - q.run);
      for (const x of lacking) parts.push({ run: x.run, open: true, size: view === 'lbs' && x.openLbs && !x.noLbs ? x.openLbs / h : (OPEN_SHARE * ref) / lacking.length });
    }
    return { b, parts, line, own: b.pallets && own > 0 ? own : null, value: seen[i], height: parts.reduce((n, x) => n + x.size, 0) };
  });
  return { view, ref, hours, target: known.length && known.every(x => Math.abs(x - known[0]) < 1e-6) ? known[0] : known.length ? null : all, top: Math.max(1, ...hours.map(x => Math.max(x.height, x.line || 0) / ref)) };
}
// Hours a pallet takes at target, or null without a weight or targets.
function targetHours(p) { return p.lbs !== null && p.cph && p.fill ? p.lbs / (p.cph * p.fill) : null; }
const pick = (o, k) => Object.fromEntries(k.map(x => [x, o[x]]));
function need(out, p, what) {
  const k = p.product?.item_code || itemKey(p.item) || '(blank)'; // a matched typo points to its main product
  if (!out.needs.has(k)) out.needs.set(k, new Set());
  out.needs.get(k).add(what);
}
export function makeBuckets(A, B) {
  const list = [];
  for (let a = A; a < B; a += 60) {
    const b = Math.min(a + 60, B);
    list.push({ a, b, hours: (b - a) / 60, breaks: [], parts: new Map(), modes: new Set(), known: 0, pallets: 0, covered: 0, qty: 0, lbs: 0, covLb: 0, tgtH: 0, cycles: 0, tgtLab: 0, heads: [], missing: false, laborEstimated: false, lbsPerHour: null, target: null, targetCycles: null, efficiency: null, cyclesPerHour: null, laborPct: null });
  }
  return list;
}

// Shift on now. In the 30-minute overlaps the finishing shift stays up until it ends.
export function currentShift(nowWall) {
  const m = ((nowWall % DAY) + DAY) % DAY, day = wallToDate(nowWall);
  if (m >= 390 && m < 870) return { date: day, shift: 1 };
  if (m >= 870 && m < 1350) return { date: day, shift: 2 };
  return { date: m < 390 ? addDays(day, -1) : day, shift: 3 };
}

// ---------- 6. What the master tables still need ----------
export const shiftBefore = ({ date, shift }) => (shift === 1 ? { date: addDays(date, -1), shift: 3 } : { date, shift: shift - 1 });
// Pounds of all four presses for the live header: the shift running now, its production day so far (1st, 2nd and 3rd
// shift, from 6 AM), and the shift before it.
export function liveTotals(built, now) {
  const sum = list => list.reduce((o, t) => { for (const p of PRESSES) { const r = pressShift(built, p.press, t.date, t.shift, now); o.pounds += r.pounds; o.pallets += r.pallets; if (r.lbsMissing) o.missing = true; } return o; }, { pounds: 0, pallets: 0, missing: false });
  const t = currentShift(now), before = shiftBefore(t);
  return { shift: { ...t, ...sum([t]) }, day: { date: t.date, ...sum([1, 2, 3].map(shift => ({ date: t.date, shift }))) }, past: { ...before, ...sum([before]) } };
}

export function productUsage(sheets) {
  const m = new Map();
  for (const s of sheets) for (const i of s.incoming || []) {
    const k = itemKey(i.item_code); if (!k) continue;
    const u = m.get(k) || { code: k, pallets: 0, customers: new Map(), presses: new Set(), modes: new Set(), upc: new Set(), last: 0 };
    u.pallets++; u.presses.add(s.press); u.modes.add(s.measurement_mode); if (s.units_per_case) u.upc.add(s.units_per_case);
    const c = String(s.customer || '').trim(); u.customers.set(c, (u.customers.get(c) || 0) + 1);
    u.last = Math.max(u.last, wall(s.created_at)); m.set(k, u);
  }
  return m;
}
// Typo codes hand their usage to the main product, so its row asks for everything it needs.
export function rollUp(use, products) {
  const m = new Map([...use].map(([k, u]) => [k, { ...u, presses: new Set(u.presses), modes: new Set(u.modes) }]));
  for (const [k, u] of use) {
    const main = products.get(k)?.same_as && findProduct(k, products)?.item_code; if (!main || main === k) continue;
    const t = m.get(main) || { code: main, pallets: 0, customers: new Map(u.customers), presses: new Set(), modes: new Set(), upc: new Set(), last: 0 };
    u.presses.forEach(x => t.presses.add(x)); u.modes.forEach(x => t.modes.add(x)); m.set(main, t);
  }
  return m;
}
export function productMissing(p, use) {
  const miss = [], v = new Set([...(use?.presses || [])].filter(Boolean).map(n => PRESSES[n - 1].vessel));
  if (p?.same_as) return miss;
  if (use?.modes.has('Cases') && !pos(p?.lbs_per_case)) miss.push('lbs per case');
  if (use?.modes.has('Units') && !pos(p?.lbs_per_unit)) miss.push('lbs per unit');
  for (const x of [425, 350]) if (v.has(x)) {
    const only4 = x === 425 && ![...use.presses].includes(1);
    if (!pos(p?.[`cph_${x}`]) && !(only4 && pos(p?.cph_press4))) miss.push(`cycles/hr ${x}L`);
    if (!pos(p?.[`fill_${x}`])) miss.push(`lbs/cycle ${x}L`);
    if (!pos(p?.[`labor_${x}`])) miss.push(`labor ${x}L`);
  }
  return miss;
}
export function suggestShift(sheets) {
  const m = new Map();
  for (const s of sheets) {
    const k = personKey(s.employee); if (!k) continue;
    const u = m.get(k) || { name: String(s.employee).trim(), sheets: 0, 1: 0, 2: 0, 3: 0, presses: new Set(), last: 0 };
    const known = resolveTimes(s).map(x => x.t).filter(x => x !== null);
    u[clockShift(known.length ? median(known) : wall(s.created_at)).shift]++;
    u.sheets++; if (s.press) u.presses.add(s.press); u.last = Math.max(u.last, wall(s.created_at)); m.set(k, u);
  }
  for (const u of m.values()) u.suggested = [1, 2, 3].sort((a, b) => u[b] - u[a])[0];
  return m;
}
export const toMap = (rows, key) => new Map(rows.map(r => [key(r), r]));

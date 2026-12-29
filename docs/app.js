import * as M from './metrics.js';
import { API_URL } from './config.js';

const api = globalThis.DASHBOARD_API || API_URL;
const app = document.getElementById('app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n0 = x => Math.round(x).toLocaleString('en-US'), n1 = x => x.toFixed(1), pct = x => `${(x * 100).toFixed(1)}%`, pct0 = x => `${Math.round(x * 100)}%`;
const DAY = 86400e3;
const box = { get(k) { try { return localStorage.getItem(k); } catch { return this[`_${k}`] ?? null; } }, set(k, v) { this[`_${k}`] = v; try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* private window */ } } };

const S = {
  tab: 'board', live: true, date: null, shift: null, token: box.get('view'), admin: box.get('admin'),
  data: null, skew: 0, loadedAt: 0, problem: null,
  chart: ['eff', 'lbs', 'cyc'].includes(box.get('chart')) ? box.get('chart') : 'eff',
  filter: { q: '', need: false }, days: 7, flagged: false, open: new Set(),
};
const nowWall = () => M.wall(Date.now() + S.skew);

async function call(action, extra = {}) {
  let r;
  try { r = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(S.admin || S.token ? { 'x-dashboard-token': S.admin || S.token } : {}) }, body: JSON.stringify({ action, ...extra }) }); }
  catch { throw Object.assign(new Error('No connection to the dashboard server. Trying again shortly.'), { status: 0 }); }
  const b = await r.json().catch(() => ({ error: 'The dashboard server sent an unreadable answer.' }));
  if (!r.ok) throw Object.assign(new Error(b.error || 'Something went wrong.'), { status: r.status });
  return b;
}
function signedOut() {
  if (S.admin) { S.admin = null; box.set('admin', null); return true; } // admin time ran out; the viewer passcode may still be good
  S.token = null; box.set('view', null); S.data = null; gate('Enter the passcode to continue.'); return false;
}

// ---------- loading ----------
function target() { if (S.live) return M.currentShift(nowWall()); return { date: S.date, shift: S.shift }; }
async function load(range) {
  const noon = d => Date.parse(d + 'T12:00:00Z');
  const t = target(), from = range ? Date.now() + S.skew - range * DAY : noon(t.date) - 2 * DAY, to = range ? Date.now() + S.skew + DAY : noon(t.date) + 2 * DAY;
  for (;;) {
    try {
      const d = await call('data', { from: new Date(from).toISOString(), to: new Date(to).toISOString() });
      S.skew = Date.parse(d.now) - Date.now(); S.loadedAt = Date.now(); S.problem = null;
      if (S.admin && d.role !== 'admin') S.admin = null;
      const x = {
        raw: d, status: d.status, sheets: d.sheets,
        products: M.toMap(d.products, p => p.item_code), employees: M.withAppShifts(M.toMap(d.employees, e => e.name_key), d.people), overrides: M.toMap(d.overrides, o => o.sheet_id),
      };
      x.built = { ...M.buildPallets(x.sheets, x.products, x.employees, x.overrides), breaks: d.breaks || [], asOf: M.wall(d.status.last_ok) ?? undefined };

      S.data = range ? { ...x, forRange: true } : x;
      return true;
    } catch (e) {
      if (e.status === 401) { if (signedOut()) continue; return false; }
      S.problem = e.message; return !!S.data;
    }
  }
}
async function show(tab = S.tab, keep) {
  S.tab = tab;
  if (!keep && !S.data) app.innerHTML = '<p class="boot">Loading…</p>';
  const asked = tab; const ok = await load(tab === 'board' ? 0 : tab === 'check' ? S.days : 45);
  if (!S.token && !S.admin) return;
  if (asked !== S.tab) return;
  if (!ok && !S.data) { app.innerHTML = `<div class="gate"><h1>Arlington production dashboard</h1><p class="err">${esc(S.problem)}</p><button class="main" id="again">Try again</button></div>`; document.getElementById('again').onclick = () => show(); return; }
  render();
}

// ---------- passcode ----------
function gate(msg = '') {
  app.innerHTML = `<form class="gate"><h1>Arlington production dashboard</h1><p>Enter the shared passcode to see the live presses.</p>
  <label for="pc">Passcode</label><input id="pc" type="password" autocomplete="current-password" required autofocus><button class="main">Open dashboard</button><p class="err" role="alert">${esc(msg)}</p></form>`;
  const f = app.querySelector('form');
  f.onsubmit = async ev => {
    ev.preventDefault(); const b = f.querySelector('button'); b.disabled = true;
    try { const r = await call('unlock', { passcode: f.pc.value }); S.token = r.token; box.set('view', r.token); await show('board'); }
    catch (e) { f.querySelector('.err').textContent = e.message; b.disabled = false; f.pc.select(); }
  };
}
function askAdmin(then) {
  const d = document.createElement('dialog');
  d.innerHTML = `<form method="dialog"><h2>Admin sign-in</h2><label for="ap">Admin password</label><input id="ap" type="password" autocomplete="off" required><p class="err" role="alert"></p><div class="two"><button type="button" id="no">Cancel</button><button class="main">Sign in</button></div></form>`;
  document.body.append(d); d.showModal(); d.onclose = () => d.remove();
  d.querySelector('#no').onclick = () => d.close();
  d.querySelector('form').onsubmit = async ev => {
    ev.preventDefault();
    try { const r = await call('admin', { password: d.querySelector('#ap').value }); S.admin = r.token; box.set('admin', r.token); d.close(); toast('Signed in as admin'); then ? then() : render(); }
    catch (e) { d.querySelector('.err').textContent = e.message; }
  };
}
let toastTimer;
function toast(msg, bad) {
  document.querySelector('.toast')?.remove(); clearTimeout(toastTimer);
  const t = document.createElement('div'); t.className = 'toast' + (bad ? ' bad' : ''); t.setAttribute('role', 'status'); t.textContent = msg; document.body.append(t);
  toastTimer = setTimeout(() => t.remove(), bad ? 6000 : 2200);
}

// ---------- frame ----------
const longDate = iso => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
function freshness() {
  const st = S.data.status, at = st.last_ok && M.wall(st.last_ok), age = at ? nowWall() - at : Infinity;
  if (S.problem) return ['late', esc(S.problem)];
  if (!at) return ['late', esc(st.error || 'Waiting for the first refresh.')];
  const every = M.refreshEvery(S.data.sheets, nowWall());
  if (age > (every === 5 ? 20 : 45)) return ['late', `Data is from ${M.wallToDate(at) === M.wallToDate(nowWall()) ? '' : longDate(M.wallToDate(at)) + ' '}${M.clock(at)}. ${esc(st.error || 'The refresh is late.')}`];
  return [st.error ? 'late' : '', `Data as of ${M.clock(at)}${S.live || S.tab !== 'board' ? `, refreshes every ${every} minutes` : ''}${st.pending ? ` (catching up, ${st.pending} sheets left)` : ''}${st.error ? `. ${esc(st.error)}` : ''}`];
}
function render() {
  const t = target(), [cls, txt] = freshness();
  const tabs = [['board', 'Presses'], ['products', 'Master data'], ['people', 'Employees'], ['check', 'Data check']];
  const keep = document.activeElement?.id, scroll = app.querySelector('.wrap')?.scrollTop;
  app.innerHTML = `<header class="top"><h1>Arlington production</h1>
   <nav aria-label="Sections">${tabs.map(([k, l]) => `<button data-tab="${k}" ${S.tab === k ? 'aria-current="page"' : ''}>${l}</button>`).join('')}</nav>
   ${S.tab === 'board' ? `<div class="when" role="group" aria-label="Shift shown"><button data-live aria-pressed="${S.live}">Live</button>
     <input type="date" id="date" aria-label="Date" value="${t.date}" max="${M.wallToDate(nowWall())}">
     ${[1, 2, 3].map(s => `<button data-shift="${s}" aria-pressed="${t.shift === s}">${['1st', '2nd', '3rd'][s - 1]}</button>`).join('')}
     <span>${M.SHIFTS[t.shift].label}</span></div>
     <div class="when pick" role="group" aria-label="What the charts show"><span>Charts</span>${Object.entries(CHARTS).map(([k, c]) => `<button data-chart="${k}" aria-pressed="${S.chart === k}">${c.button}</button>`).join('')}</div>` : ''}
   <p class="fresh ${cls}">${txt}</p></header>${S.live && S.tab === 'board' ? totals() : ''}<main></main>`;
  app.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { if (S.tab !== b.dataset.tab) show(b.dataset.tab); });
  const main = app.querySelector('main');
  if (S.tab === 'board') {
    app.querySelector('[data-live]').onclick = () => { S.live = true; show(); };
    app.querySelector('#date').onchange = e => { if (!e.target.value) return; S.live = false; S.shift = t.shift; S.date = e.target.value; show(); };
    app.querySelectorAll('[data-shift]').forEach(b => b.onclick = () => { S.live = false; S.date = t.date; S.shift = +b.dataset.shift; show(); });
    app.querySelectorAll('[data-chart]').forEach(b => b.onclick = () => { S.chart = b.dataset.chart; box.set('chart', S.chart); render(); });
    try { board(main, t); } catch (e) { console.error(e); main.className = 'page'; main.innerHTML = `<h2>The presses could not be shown</h2><p class="lead">Update the browser on this device, or open the dashboard in Chrome. Details: ${esc(e.message)}</p>`; }
  } else ({ products, people, check })[S.tab](main);
  if (keep) document.getElementById(keep)?.focus({ preventScroll: true });
  const w = app.querySelector('.wrap'); if (w && scroll) w.scrollTop = scroll;
}

// ---------- live totals ----------
function totals() {
  try {
    const x = M.liveTotals(S.data.built, nowWall()), nth = s => ['1st', '2nd', '3rd'][s - 1];
    const one = (h, what, r) => `<div><h2>${h}</h2><p class="v">${n0(r.pounds)}${r.missing ? '<span title="Some products have no weight in Master data yet">+</span>' : ''}<small>lb</small></p><p class="d">${what}, ${r.pallets} ${r.pallets === 1 ? 'pallet' : 'pallets'}</p></div>`;
    return `<section class="totals" aria-label="Total pounds, all presses">${one('This shift', `${nth(x.shift.shift)} shift`, x.shift)}${one('Today', `${longDate(x.day.date)}, all shifts`, x.day)}${one('Past shift', `${nth(x.past.shift)} shift${x.past.date === x.shift.date ? '' : ` ${longDate(x.past.date)}`}`, x.past)}</section>`;
  } catch (e) { console.error(e); return ''; } // the presses still show
}

// ---------- the four presses ----------
function mark(x) {
  const p = Math.round(x * 1000) / 10;
  if (p >= 95) return '<svg class="mark" viewBox="0 0 12 12" role="img" aria-label="on target"><path d="M6 1l5.5 10H.5z" fill="#0aac23"/></svg>';
  if (p >= 90) return '<svg class="mark" viewBox="0 0 12 12" role="img" aria-label="close to target"><circle cx="6" cy="6" r="5" fill="#fbb315"/></svg>';
  return '<svg class="mark" viewBox="0 0 12 12" role="img" aria-label="below target"><path d="M6 11L.5 1h11z" fill="#dc3c3d"/></svg>';
}
const hourName = b => { const h = w => ((Math.floor(w / 60) % 24) + 24) % 24, f = w => { const m = w % 60; return `${h(w) % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''}`; }; return `${f(b.a)}–${f(b.b)}`; };
function board(main, t) {
  const now = nowWall(), shown = [1, 2, 3, 4].map(p => M.pressShift(S.data.built, p, t.date, t.shift, now));
  // Every press uses the same scale against its target, so a bar's height means the same thing everywhere.
  const bars = shown.map(r => M.hourBars(r, S.chart)), top = Math.min(2, Math.max(1.1, ...bars.map(x => x.top))) * 1.14;
  main.className = 'board';
  main.innerHTML = shown.map((r, i) => press(r, now, bars[i], top)).join('');
  main.querySelectorAll('[data-go]').forEach(b => b.onclick = () => { if (b.dataset.go === 'products') S.filter = { q: b.dataset.q || '', need: false }; else S.flagged = b.dataset.go === 'check' && !!b.dataset.marked; show(b.dataset.go); });
}
const COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2'], REST = '#7d858e';
const colorOf = i => COLORS[i] || REST;
function runName(r) {
  if (r.items > 1) return `${r.customer}, ${r.items} items, PO ${r.po}`;
  const name = r.named ? r.name : r.name ? `Item ${r.name}` : 'No item code';
  const same = r.customer && name.toLowerCase().startsWith(r.customer.toLowerCase().split(' ')[0]);
  return `${name}, ${same || !r.customer ? '' : r.customer + ' '}PO ${r.po || 'missing'}`;
}
const runTotal = r => (r.mode === 'Pounds' || !r.lbsMissing ? `${n0(r.lbs)} lb` : `${n0(r.qty)} ${M.unitWord(r.mode)}`);
const CHARTS = {
  eff: { button: 'Efficiency', name: 'Efficiency', show: pct0, unit: '' },
  lbs: { button: 'Pounds', name: 'Lbs/hr', show: n0, unit: ' lb per hour' },
  cyc: { button: 'Cycles', name: 'Cycles/hr', show: n1, unit: ' cycles per hour' },
};
function press(r, now, x4, scale) {
  const L = r.latest, prod = L && M.findProduct(L.item, S.data.products);
  const job = L ? `<b>${esc(prod?.description || L.item || 'No item yet')}</b> ${[L.customer, L.po && `PO ${L.po}`, L.person?.name || L.employee, L.headcount ? `crew of ${L.headcount}` : 'no headcount'].filter(Boolean).map(esc).join(', ')}` : '';
  const head = last => `<div class="phead"><h2>Press ${r.press}</h2><span class="job" title="${esc(job.replace(/<[^>]+>/g, ''))}">${job}</span><span class="last">${last}</span></div>`;
  if (!r.pallets) return `<section class="press" aria-label="Press ${r.press}">${head(`${r.vessel}L`)}<div class="idle">${L ? 'Sheet open, no pallets completed yet' : now < M.shiftStart(r.date, r.shift) ? 'This shift has not started' : 'No sheets for this shift'}</div></section>`;
  const none = '<span class="none">–</span>', partial = r.coverage < 1;
  const noTarget = r.coverage ? `Targets on ${pct0(r.coverage)} of pallets` : 'No target yet';
  const k = (h, v, d) => `<div><h3>${h}</h3><p class="v">${v}</p><p class="d" title="${esc(d)}">${esc(d)}</p></div>`;
  const total = r.pounds ? n0(r.pounds) + (r.lbsMissing ? '+' : '') : none;
  const kp = k('Lbs per hour', r.lbsPerHour ? n0(r.lbsPerHour) + (r.lbsMissing ? '+' : '') : none, r.targetLbsPerHour ? `Target ${n0(r.targetLbsPerHour)}` : noTarget)
    + k('Cycles/hr (est.)', r.cyclesPerHour ? n1(r.cyclesPerHour) : none, r.targetCyclesPerHour ? `Target ${n1(r.targetCyclesPerHour)}` : noTarget)
    + k('Total pounds', total, [r.cases && `${n0(r.cases)} cases`, r.units && `${n0(r.units)} units`, `${r.pallets} pallets`].filter(Boolean).join(', '))
    + k('Efficiency', r.efficiency ? mark(r.efficiency) + pct(r.efficiency) : none, r.efficiency ? (partial ? `From ${pct0(r.coverage)} of pallets` : 'Target 100%') : noTarget)
    + k('Lbs/labor hr %', r.laborPct ? mark(r.laborPct) + pct(r.laborPct) : none, r.laborPct ? (r.laborEstimated ? 'Est., no headcount' : 'Target 100%') : noTarget);
  const tip = x => `${runName(x)}: ${x.pallets} pallets, ${runTotal(x)}, ${M.clock(x.first)} to ${M.clock(x.last)}`;
  const legend = `<ul class="runs" aria-label="Runs this shift">${r.runs.slice(0, COLORS.length).map(x => `<li title="${esc(tip(x))}"><i style="background:${colorOf(x.index)}"></i>${esc(runName(x))} <b>${runTotal(x)}</b></li>`).join('')}${r.runs.length > COLORS.length ? `<li title="${esc(r.runs.slice(COLORS.length).map(tip).join('\n'))}"><i style="background:${REST}"></i>${r.runs.length - COLORS.length} more runs</li>` : ''}</ul>`;
  const pause = b => (b.breaks.length ? `<span class="pause" title="${esc(r.breaks.filter(x => x.a < b.b && x.b > b.a).map(x => `${x.kind === 'Lunch' ? 'Lunch' : 'Break'} at ${M.clock(x.a)}, deducted`).join('\n'))}">${b.breaks.join('<br>')}</span>` : '');
  const view = CHARTS[x4.view], top = x4.ref * scale, at = v => `${Math.min(v / top, 1) * 100}%`;
  const cols = x4.hours.map(({ b, parts, line, value }) => {
    const style = `style="--at:${line ? at(line) : '-9999px'}"`;
    if (!b.pallets) return `<div class="col" ${style}>${pause(b)}</div>`;
    let y = 0;
    const segs = parts.map(x => {
      const from = y; y = Math.min(y + x.size, top); const h = y - from; if (h <= 0) return '';
      return `<div class="seg${b.now ? ' now' : ''}${x.open ? ' open' : ''}" style="--c:${colorOf(x.run)};bottom:calc(${(from / top) * 100}% + ${from ? 2 : 0}px);height:calc(${(h / top) * 100}% - ${from ? 2 : 0}px)" title="${esc(runName(r.runs[x.run]))}: ${x.open ? 'no target yet' : view.show(x.size) + view.unit}"></div>`;
    }).join('');
    const label = b.efficiency ? (b.now ? '' : mark(b.efficiency)) + view.show(value) : value > 0 ? `${view.show(value)}${b.missing || x4.view !== 'lbs' ? '+' : ''}` : b.hours > 0 ? '<small>No target</small>' : '';
    return `<div class="col" ${style}>${pause(b)}${segs}<span class="val" style="bottom:${Math.min(y / top, .9) * 100}%">${label}</span></div>`;
  }).join('');
  const row = (label, cls, f) => `<div class="r l ${cls}">${label}</div>` + x4.hours.map(x => `<div class="r ${cls}${x.b.now ? ' now' : ''}">${f(x.b, x)}</div>`).join('');
  const dash = b => (b.pallets ? none : '');
  const pounds = b => { const h = b.hours; return !b.pallets || !(h > 0) ? '' : b.lbs ? n0(b.lbs / h) + (b.missing ? '+' : '') : b.missing ? `${n0(b.qty / h)} ${b.modes.size === 1 && b.modes.has('Units') ? 'un' : b.modes.has('Units') ? 'qty' : 'cs'}` : none; };
  const labor = row('Labor %', 'b', b => (b.laborPct ? pct0(b.laborPct) + (b.laborEstimated ? '*' : '') : dash(b)));
  const rows = x4.view === 'eff'
    ? row('Lbs/hr', 'e', pounds) + row('Cycles/hr', 'c', b => (b.cyclesPerHour ? n1(b.cyclesPerHour) : dash(b)))
    : row('Target', 'e', (b, x) => (x.own ? view.show(x.own) : dash(b))) + row('Efficiency', 'c', b => (b.efficiency ? pct0(b.efficiency) : dash(b)));
  const mid = x4.target || (x4.hours.find(x => x.own) || {}).own;
  const cap = mid ? `<i style="bottom:${at(mid)}">${x4.view === 'eff' ? '100%' : `Target${x4.target ? `<br>${view.show(x4.target)}` : ''}`}</i>` : '';
  const chart = `<div class="chart ${x4.view}" role="group" aria-label="${view.name} hour by hour"><div class="cap">${view.name}${cap}</div>${cols}` + row('Hour', 'h', hourName) + rows + labor + '</div>';
  const needs = [...r.needs].map(([c, set]) => `${c}: ${[...set].join(', ')}`);
  const note = needs.length ? `<p class="note" title="${esc(needs.join(' | '))}"><button data-go="products" data-q="${needs.length === 1 ? esc([...r.needs.keys()][0]) : ''}">Master data needed</button> ${esc(needs.join('; '))}</p>` : '';
  const odd = ['high', 'quantity', 'duplicate'].filter(f => r.flags.has(f));
  const doubt = odd.length ? `<p class="note"><button data-go="check" ${odd.some(f => f !== 'high') ? 'data-marked="1"' : ''}>Check the sheets</button> ${odd.map(f => FLAGS[f]).join('; ')}</p>` : '';
  return `<section class="press" aria-label="Press ${r.press}">${head(`Ran ${M.clock(r.start)} to ${M.clock(r.end)}${r.breakHours ? ', less breaks' : ''}`)}<div class="kpis">${kp}</div>${legend}${note}${doubt}${chart}</section>`;
}

// ---------- master data ----------
const adminBar = () => (S.admin ? '<span class="tag k">Admin: changes save as you leave each box</span>' : '<button class="main" id="adm">Sign in to edit</button>');
function wireAdmin(main) { const b = main.querySelector('#adm'); if (b) b.onclick = () => askAdmin(); }
// changed: the boxes that were edited. The server writes only those, so another admin's edits to the same row stay.
async function save(kind, row, changed, el, extra = {}) {
  try { const r = await call('save', { kind, row, changed, ...extra }); toast('Saved'); return r.row; }
  catch (e) { if (e.status === 401 && signedOut()) askAdmin(); toast(e.message, true); if (el) el.focus(); return null; }
}
function products(main) {
  main.className = 'page';
  const D = S.data, use = M.rollUp(M.productUsage(D.sheets), D.products), codes = new Set([...use.keys(), ...D.products.keys()]);
  let rows = [...codes].map(code => { const p = D.products.get(code) || { item_code: code }, u = use.get(code); return { code, p, u, miss: M.productMissing(p, u) }; })
    .sort((a, b) => (b.u?.pallets || 0) - (a.u?.pallets || 0) || a.code.localeCompare(b.code));
  const need = rows.filter(r => r.miss.length).length;
  main.innerHTML = `<h2>Master data</h2><p class="lead">Every item code found on the last 45 days of sheets, busiest first. Yellow boxes are what the dashboard still needs. If a code is a typo of another one, put the right code under Same as.</p>
   <div class="tools">${adminBar()}<input id="q" type="search" placeholder="Search item, product or customer" value="${esc(S.filter.q)}" size="30"><label><input type="checkbox" id="need" ${S.filter.need ? 'checked' : ''}> Only items that need data (${need})</label><span class="grow"></span>${S.admin ? '<button id="add">Add a product</button>' : ''}</div>
   <div class="wrap ${S.admin ? 'can' : ''}"><table><thead><tr><th colspan="7"></th><th colspan="4" class="g">425L, presses 1 and 4</th><th colspan="3" class="g">350L, presses 2 and 3</th><th colspan="2" class="g"></th></tr>
   <tr><th>Item code</th><th>Product name</th><th>Customer</th><th class="n">Pallets</th><th>Presses</th><th class="n">Lbs per case</th><th class="n">Lbs per unit</th><th class="n g">Cycles/hr</th><th class="n">Press 4 cycles/hr</th><th class="n">Lbs/cycle</th><th class="n">Labor</th><th class="n g">Cycles/hr</th><th class="n">Lbs/cycle</th><th class="n">Labor</th><th class="g">Same as</th><th>Status</th></tr></thead><tbody></tbody></table></div>`;
  wireAdmin(main);
  const body = main.querySelector('tbody'), ro = S.admin ? '' : 'readonly tabindex="-1"';
  const cell = (r, k, cls, want, off, g) => `<td class="${want ? 'want' : off ? 'off' : ''}${g ? ' g' : ''}"><input class="${cls}" data-k="${k}" ${cls === 'num' ? 'inputmode="decimal"' : ''} value="${esc(r.p[k] ?? '')}" aria-label="${esc(r.code + ' ' + k.replace(/_/g, ' '))}" ${ro}></td>`;
  const draw = r => {
    const has = v => [...(r.u?.presses || [])].some(n => n && M.PRESSES[n - 1].vessel === v), w = t => r.miss.includes(t), alias = !!r.p.same_as;
    const cust = r.p.customer || (r.u ? [...r.u.customers].sort((a, b) => b[1] - a[1])[0][0] : '');
    return `<tr data-code="${esc(r.code)}"><td><b title="${esc(r.code)}">${esc(r.code.length > 22 ? r.code.slice(0, 21) + '…' : r.code)}</b></td>${cell(r, 'description', 'txt')}<td><input class="txt" data-k="customer" value="${esc(cust)}" aria-label="${esc(r.code)} customer" ${ro}></td>
     <td class="n">${r.u?.pallets || 0}</td><td>${[...(r.u?.presses || [])].filter(Boolean).sort().join(', ')}</td>${cell(r, 'lbs_per_case', 'num', w('lbs per case'), alias || (r.u && !r.u.modes.has('Cases')))}${cell(r, 'lbs_per_unit', 'num', w('lbs per unit'), alias || (r.u && !r.u.modes.has('Units')))}
     ${cell(r, 'cph_425', 'num', w('cycles/hr 425L'), !has(425), 1)}${cell(r, 'cph_press4', 'num', false, true)}${cell(r, 'fill_425', 'num', w('lbs/cycle 425L'), !has(425))}${cell(r, 'labor_425', 'num', w('labor 425L'), !has(425))}
     ${cell(r, 'cph_350', 'num', w('cycles/hr 350L'), !has(350), 1)}${cell(r, 'fill_350', 'num', w('lbs/cycle 350L'), !has(350))}${cell(r, 'labor_350', 'num', w('labor 350L'), !has(350))}
     ${cell(r, 'same_as', 'num', false, false, 1)}<td>${alias ? `<span class="tag">Uses ${esc(r.p.same_as)}</span>` : r.miss.length ? `<span class="tag w">Needs ${r.miss.length}</span>` : '<span class="tag k">Ready</span>'}</td></tr>`;
  };
  const list = () => {
    const q = S.filter.q.toLowerCase();
    const seen = rows.filter(r => (!S.filter.need || r.miss.length) && (!q || [r.code, r.p.description, r.p.customer, ...(r.u?.customers.keys() || [])].some(x => String(x || '').toLowerCase().includes(q))));
    body.innerHTML = seen.map(draw).join('') || '<tr><td colspan="16">Nothing matches.</td></tr>';
  };
  list();
  main.querySelector('#q').oninput = e => { S.filter.q = e.target.value; list(); };
  main.querySelector('#need').onchange = e => { S.filter.need = e.target.checked; list(); };
  body.onchange = async e => {
    const tr = e.target.closest('tr'); if (!tr || !S.admin) return;
    const row = { ...(D.products.get(tr.dataset.code) || {}), item_code: tr.dataset.code };
    tr.querySelectorAll('[data-k]').forEach(i => { row[i.dataset.k] = i.value; });
    const saved = await save('product', row, [e.target.dataset.k], e.target);
    if (!saved) { e.target.value = D.products.get(tr.dataset.code)?.[e.target.dataset.k] ?? ''; return; }
    if (e.target.dataset.k === 'same_as') { await show('products', true); return; }
    D.products.set(saved.item_code, saved); const r = rows.find(x => x.code === saved.item_code); r.p = saved; r.miss = M.productMissing(saved, r.u);
    const next = document.activeElement?.closest?.('tr') === tr ? document.activeElement.dataset.k : null, tmp = document.createElement('tbody');
    if (tr.contains(document.activeElement) && document.activeElement.value !== String(saved[next] ?? '') && next !== e.target.dataset.k) return; // already typing in the next box
    tmp.innerHTML = draw(r); const fresh = tmp.firstElementChild; tr.replaceWith(fresh); if (next) { const i = fresh.querySelector(`[data-k="${next}"]`); i.focus(); i.select(); }
  };
  const add = main.querySelector('#add');
  if (add) add.onclick = () => ask('Add a product', 'Item code', async v => {
    const code = M.itemKey(v), old = D.products.has(code);
    if (old) toast(`${code} is already in the list.`, true);
    const s = old ? { item_code: code } : await save('product', { item_code: v }, [], null, { create: true });
    if (s) { S.filter = { q: s.item_code, need: false }; show(); }
  });
}
function ask(title, label, done) {
  const d = document.createElement('dialog');
  d.innerHTML = `<form method="dialog"><h2>${esc(title)}</h2><label for="av">${esc(label)}</label><input id="av" required><div class="two"><button type="button" id="no">Cancel</button><button class="main">Add</button></div></form>`;
  document.body.append(d); d.showModal(); d.onclose = () => d.remove(); d.querySelector('#no').onclick = () => d.close();
  d.querySelector('form').onsubmit = e => { e.preventDefault(); const v = d.querySelector('#av').value; d.close(); done(v); };
}

// ---------- employees ----------
const shiftSelect = (v, attrs = '', blank = 'Not set') => `<select ${attrs}><option value="">${blank}</option>${[1, 2, 3].map(s => `<option value="${s}" ${+v === s ? 'selected' : ''}>${M.SHIFTS[s].name}</option>`).join('')}</select>`;
function people(main) {
  main.className = 'page';
  const D = S.data, use = M.suggestShift(D.sheets), keys = new Set([...use.keys(), ...D.employees.keys()]);
  const rows = [...keys].map(k => ({ k, u: use.get(k), e: D.employees.get(k) || { name_key: k, name: use.get(k).name } }))
    .sort((a, b) => (a.e.shift || (a.e.same_as ? 8 : 0)) - (b.e.shift || (b.e.same_as ? 8 : 0)) || (b.u?.sheets || 0) - (a.u?.sheets || 0));
  const todo = rows.filter(r => !r.e.shift && !r.e.same_as && r.u);
  main.innerHTML = `<h2>Employees</h2><p class="lead">The assigned shift decides where an operator's sheets go, including the overlaps at 2:00, 10:00 and 6:00. Shifts set in the reconciliation app, under Manage users, are used here on their own. Choose one here only for someone without a login, or to use a different shift. If a name is misspelled, choose the right person under Same person as.</p>
   <div class="tools">${adminBar()}<span class="grow"></span>${S.admin && todo.length ? `<button id="fill">Use the suggested shift for ${todo.length} unassigned</button>` : ''}</div>
   <div class="wrap ${S.admin ? 'can' : ''}"><table><thead><tr><th>Name on the sheet</th><th class="n">Sheets, 45 days</th><th>Presses</th><th>Suggested from times</th><th>Assigned shift</th><th>Same person as</th><th>Verified</th></tr></thead><tbody>${rows.map(r => `<tr data-key="${esc(r.k)}"><td><b>${esc(r.e.name)}</b></td><td class="n">${r.u?.sheets || 0}</td><td>${[...(r.u?.presses || [])].sort().join(', ')}</td>
   <td>${r.u ? `${M.SHIFTS[r.u.suggested].name} <span class="none">(${r.u[r.u.suggested]} of ${r.u.sheets})</span>` : ''}</td><td class="${!r.e.shift && !r.e.same_as ? 'want' : ''}">${shiftSelect(r.e.app ? null : r.e.shift, `data-k="shift" aria-label="${esc(r.e.name)} shift" ${S.admin && !r.e.same_as ? '' : 'disabled'}`, r.e.app ? `${M.SHIFTS[r.e.shift].name} (from the app)` : undefined)}</td>
   <td><select data-k="same_as" aria-label="${esc(r.e.name)} same person as" ${S.admin ? '' : 'disabled'}><option value=""></option>${rows.filter(x => x.k !== r.k && !x.e.same_as).sort((a, b) => a.e.name.localeCompare(b.e.name)).map(x => `<option value="${esc(x.k)}" ${r.e.same_as === x.k ? 'selected' : ''}>${esc(x.e.name)}</option>`).join('')}</select></td>
   <td>${r.e.app ? '<span class="tag k">From the app</span>' : ''}<input type="checkbox" data-k="verified" ${r.e.app ? 'hidden' : ''} style="width:18px" aria-label="${esc(r.e.name)} verified" ${r.e.verified ? 'checked' : ''} ${S.admin ? '' : 'disabled'}></td></tr>`).join('')}</tbody></table></div>`;
  wireAdmin(main);
  main.querySelector('tbody').onchange = async e => {
    const tr = e.target.closest('tr'), r = rows.find(x => x.k === tr.dataset.key), g = k => tr.querySelector(`[data-k="${k}"]`);
    if (await save('employee', { name: r.e.name, shift: g('shift').value, same_as: g('same_as').value, verified: g('verified').checked }, [e.target.dataset.k], e.target)) await show('people', true); else render();
  };
  const f = main.querySelector('#fill');
  if (f) f.onclick = async () => { f.disabled = true; let n = 0; for (const r of todo) if (await save('employee', { name: r.e.name, shift: r.u.suggested }, ['shift'])) n++; else break; await show('people', true); toast(`${n} shifts filled in. Check them and tick Verified.`); };
}

// ---------- data check ----------
const FLAGS = { ampm: 'AM/PM corrected', doubt: 'Time looks wrong', missing: 'Completion time missing', unassigned: 'Operator has no shift', outside: 'Worked outside assigned shift', headcount: 'No headcount', press: 'No press', lbs: 'No lbs per case or unit', targets: 'No targets', quantity: 'Quantity far above usual', duplicate: 'Same pallet entered twice', high: 'Efficiency too high to be right' };
function check(main) {
  main.className = 'page';
  const D = S.data, all = D.built.info.filter(r => r.sheet.created_at).sort((a, b) => Date.parse(b.sheet.created_at) - Date.parse(a.sheet.created_at));
  const quality = r => [...r.flags].some(f => !['lbs', 'targets'].includes(f)), rows = S.flagged ? all.filter(quality) : all;
  const count = {}; for (const r of all) for (const f of r.flags) count[f] = (count[f] || 0) + 1;
  main.innerHTML = `<h2>Data check</h2><p class="lead">Every sheet the dashboard read and how it was used. Nothing here changes the reconciliation project. Pounds use the incoming pallets.</p>
   <div class="tools">${adminBar()}<select id="days" aria-label="Period">${[2, 7, 14, 30].map(d => `<option value="${d}" ${S.days === d ? 'selected' : ''}>Last ${d} days</option>`).join('')}</select><label><input type="checkbox" id="fl" ${S.flagged ? 'checked' : ''}> Only sheets to look at (${all.filter(quality).length} of ${all.length})</label><span class="grow"></span><button id="csv">Download pallets (CSV)</button>${S.admin ? '<button id="sync">Refresh from sheets now</button>' : ''}</div>
   <p style="margin-bottom:10px">${Object.entries(count).sort((a, b) => b[1] - a[1]).map(([f, n]) => `<span class="tag ${['lbs', 'targets'].includes(f) ? '' : 'w'}">${FLAGS[f]}: ${n}</span>`).join('')}</p>
   <div class="wrap ${S.admin ? 'can' : ''}"><table><thead><tr><th></th><th>Counted in</th><th>Press</th><th>Customer</th><th>PO</th><th>Item</th><th>Operator</th><th class="n">Crew</th><th class="n">Pallets</th><th class="n">Quantity</th><th class="n">Pounds</th><th>First to last pallet</th><th>Status</th><th>To look at</th><th>Move to shift</th><th>Leave out</th></tr></thead><tbody>${rows.map(r => {
    const s = r.sheet, o = D.overrides.get(s.id), open = S.open.has(s.id);
    return `<tr data-id="${s.id}" class="${r.excluded ? 'out' : ''}"><td><button data-open aria-expanded="${open}" aria-label="Show pallets">${open ? '−' : '+'}</button></td><td>${longDate(r.date)}, ${M.SHIFTS[r.shift].name}</td><td>${s.press ?? ''}</td><td>${esc(s.customer)}</td><td>${esc(s.po)}${s.run_number ? ` run ${s.run_number}` : ''}</td><td title="${esc(s.incoming?.[0]?.item_code)}">${esc(String(s.incoming?.[0]?.item_code || '').slice(0, 14))}</td><td>${esc(s.employee)}</td><td class="n">${s.headcount || ''}</td><td class="n">${r.pallets}${r.waiting ? ` (+${r.waiting} open)` : ''}</td><td class="n">${n0(r.qty)} ${({ cases: 'cs' })[M.unitWord(s.measurement_mode)] || M.unitWord(s.measurement_mode)}</td><td class="n">${r.lbsMissing ? '–' : n0(r.lbs)}</td>
    <td>${Number.isFinite(r.first) && Number.isFinite(r.last) ? `${M.clock(r.first)} to ${M.clock(r.last)}` : ''}</td><td>${s.status === 'Draft' ? 'Open' : 'Submitted'}</td><td class="fl">${[...r.flags].filter(f => !['lbs', 'targets'].includes(f)).map(f => `<span class="tag w">${FLAGS[f]}</span>`).join('')}</td>
    <td>${shiftSelect(o?.shift, `data-k="shift" aria-label="Move to shift" ${S.admin ? '' : 'disabled'}`, 'Auto')}</td><td><input type="checkbox" data-k="excluded" style="width:18px" aria-label="Leave out" ${o?.excluded ? 'checked' : ''} ${S.admin ? '' : 'disabled'}></td></tr>${open ? detail(s) : ''}`;
  }).join('') || '<tr><td colspan="16">No sheets in this period.</td></tr>'}</tbody></table></div>`;
  wireAdmin(main);
  main.querySelector('#days').onchange = e => { S.days = +e.target.value; show('check', true); };
  main.querySelector('#fl').onchange = e => { S.flagged = e.target.checked; render(); };
  main.querySelector('#csv').onclick = csv;
  const sy = main.querySelector('#sync'); if (sy) sy.onclick = async () => { sy.disabled = true; try { let r = await call('sync');
    if (r.held && confirm(`${r.held} sheets kept here are no longer in the reconciliation app's list. Remove them from the dashboard?\n\nOnly do this if they really were voided or deleted there. Sheets older than 60 days cannot be read again.`)) r = await call('sync', { remove: r.held });
    toast(r.skipped ? 'A refresh is already running or paused.' : `Refreshed, ${r.updated} sheets updated`); } catch (e) { toast(e.message, true); } show('check', true); };
  main.querySelectorAll('[data-open]').forEach(b => b.onclick = () => { const id = b.closest('tr').dataset.id; S.open.has(id) ? S.open.delete(id) : S.open.add(id); render(); });
  main.querySelector('tbody').onchange = async e => {
    const tr = e.target.closest('tr[data-id]'), g = k => tr.querySelector(`[data-k="${k}"]`);
    if (await save('override', { sheet_id: tr.dataset.id, shift: g('shift').value, excluded: g('excluded').checked }, [e.target.dataset.k], e.target)) await show('check', true); else render();
  };
}
function detail(s) {
  const t = M.resolveTimes(s), marks = new Map(S.data.built.pallets.filter(p => p.sheet === s).map(p => [p.row, p.marks]));
  return `<tr class="sub"><td></td><td colspan="15"><table><thead><tr><th>#</th><th>Incoming pallet</th><th>Item</th><th class="n">Received</th><th>Time on sheet</th><th>Time used</th><th></th></tr></thead><tbody>${(s.incoming || []).map((i, n) => {
    const f = s.finished?.[n], x = t[n]; const typed = f?.completion_time?.slice(0, 5).split(':').map(Number);
    return `<tr><td>${n + 1}</td><td>${esc(i.pallet_id)}</td><td>${esc(i.item_code)}</td><td class="n">${i.cases_received ?? ''}</td><td>${typed ? M.clock(typed[0] * 60 + typed[1]) : 'none'}</td><td>${x?.t != null ? M.clock(x.t) : ''}</td><td>${[x?.flag, ...(marks.get(n) || [])].filter(Boolean).map(f => `<span class="tag w">${FLAGS[f]}</span>`).join('')}</td></tr>`;
  }).join('')}</tbody></table></td></tr>`;
}
function csv() {
  const q = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows = [['Production date', 'Shift', 'Press', 'Customer', 'PO', 'Run', 'Operator', 'Headcount', 'Item code', 'Product', 'Incoming pallet', 'Completed', 'Quantity', 'Unit', 'Pounds', 'Target cycles/hr', 'Target lbs/cycle', 'Target labor', 'Note']];
  for (const p of [...S.data.built.pallets].sort((a, b) => a.t - b.t)) rows.push([p.date, p.shift, p.press, p.sheet.customer, p.sheet.po, p.sheet.run_number, p.person?.name || p.sheet.employee, p.heads, p.item, p.product?.description, p.pallet, `${M.wallToDate(p.t)} ${M.clock(p.t)}`, p.qty, M.unitWord(p.mode), p.lbs, p.cph, p.fill, p.labor, [p.flag, ...p.marks].filter(Boolean).map(f => FLAGS[f]).join('; ')]);
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + rows.map(r => r.map(q).join(',')).join('\r\n')], { type: 'text/csv' }));
  a.download = `pallets-last-${S.days}-days.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- keep it live ----------
setInterval(async () => {
  if (document.hidden || S.tab !== 'board' || !S.data || (!S.token && !S.admin)) return;
  if (Date.now() - S.loadedAt > 3 * 60e3 || S.problem) await show('board', true); else render();
}, 30e3);
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.tab === 'board' && S.data) show('board', true); });

S.token || S.admin ? show('board') : gate();

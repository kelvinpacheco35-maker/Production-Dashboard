// Stand-ins for the database and the reconciliation app. All names here are invented.
import { createHandler } from '../supabase/functions/dashboard-api/handler.js';
export function fakeStore() {
  const t = { products: new Map(), employees: new Map(), sheet_overrides: new Map() }, sheets = new Map(), fails = new Map(), log = [];
  let st = { cron_key: 'cron-secret', running_until: 0, blocked_until: 0, last_try: null, last_ok: null, last_error: null, pending: 0 };
  const s = {
    t, sheetsMap: sheets, log, clock: () => Date.now(),
    state: async () => ({ ...st }), saveDowntimes: async (rows, at) => { if (!(Date.parse(st.downtimes_at || 0) >= Date.parse(at))) st = { ...st, downtimes: rows, downtimes_at: at }; }, patchState: async p => { st = { ...st, ...p }; },
    claimSync: async () => { const n = s.clock(); if (+new Date(st.running_until) > n || +new Date(st.blocked_until) > n) return false; st.running_until = new Date(n + 180e3).toISOString(); st.last_try = new Date(n).toISOString(); return true; },
    versions: async () => new Map([...sheets].map(([k, v]) => [k, v.updated_at])),
    saveSheets: async r => r.forEach(x => sheets.set(x.id, x)), removeSheets: async ids => ids.forEach(i => sheets.delete(i)),
    sheets: async (a, b) => [...sheets.values()].filter(x => Date.parse(x.created_at) >= Date.parse(a) && Date.parse(x.created_at) < Date.parse(b)),
    all: async n => [...t[n].values()], upsert: async (n, k, row) => { const v = { ...t[n].get(row[k]), ...row }; t[n].set(row[k], v); log.push([n, row[k]]); return v; },
    addEmployees: async l => l.forEach(([k, name]) => t.employees.has(k) || t.employees.set(k, { name_key: k, name, shift: null, same_as: null, verified: false })),
    failures: async id => fails.get(id) || 0, countFailure: async id => fails.set(id, (fails.get(id) || 0) + 1),
  };
  return s;
}
export function fakeSource(sheets, { pin = '123456' } = {}) {
  const calls = [], tokens = new Set(); let n = 0;
  const f = async (url, init) => {
    const { action, payload } = JSON.parse(init.body), tok = init.headers['x-app-session'];
    calls.push(action); const reply = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
    if (action === 'login') { if (payload.secret !== pin) return reply({ error: 'Incorrect username or password/PIN.' }, 401); const token = 'tok' + ++n; tokens.add(token); return reply({ token, expires_at: new Date(f.clock() + 12 * 3600e3).toISOString() }); }
    if (!tokens.has(tok)) return reply({ error: 'Your session expired.' }, 401);
    if (action === 'list') return reply({ sheets: f.sheets.map(({ incoming, finished, created_at, headcount, ...r }) => r) });
    if (action === 'get') { const s = f.sheets.find(x => x.id === payload.id); return s ? reply({ sheet: { ...s, notes: 'private note' } }) : reply({ error: 'Sheet not found.' }, 404); }
    if (action === 'plan_list' && payload.downtime === true) return f.downtime === null ? reply({ error: 'This action is not allowed for your account.' }, 403) : reply({ now: new Date(f.clock()).toISOString(), test: f.test, reasons: [], rows: f.downtime });
    if (action === 'plan_list' && payload.breaks === true) return f.breaks ? reply({ now: '', breaks: f.breaks, ...(payload.people === true && f.people ? { people: f.people } : {}) }) : reply({ runs: [] });
    return reply({ error: 'WRITE ATTEMPTED' }, 500);
  };
  return Object.assign(f, { calls, tokens, sheets, downtime: [], test: true, clock: () => Date.now() });
}
export const ENV = { SIGNING_KEY: 'k', VIEW_PASSCODE: 'view-pass', ADMIN_PASSWORD: 'admin-pass-1', SOURCE_URL: 'http://source', SOURCE_KEY: 'p', SOURCE_USERNAME: 'dashboard', SOURCE_PIN: '123456' };
export function setup(sheets, { now = () => Date.now(), env = ENV } = {}) {
  const store = fakeStore(), source = fakeSource(sheets); store.clock = source.clock = now;
  const handler = createHandler({ store, env, fetch: source, now });
  const call = async (body, headers = {}) => { const r = await handler(new Request('http://x', { method: 'POST', headers, body: JSON.stringify(body) })); return { status: r.status, body: await r.json() }; };
  return { store, source, handler, call };
}

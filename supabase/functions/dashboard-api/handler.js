// The dashboard's whole server. index.ts connects it to Supabase; the tests connect it to stand-ins.
// It can only call four reading actions on the reconciliation app: login, list, get and plan_list (the breaks, the assigned shifts and what is down).
const SOURCE_ACTIONS = new Set(['login', 'list', 'get', 'plan_list']);
// Supabase allows a function 30 calls to other functions per run: two sign-ins, two lists, the breaks, the downtime and 24 sheets fit.
const KEEP_DAYS = 60, MAX_PER_RUN = 24, STALE_MINUTES = 16;
const enc = new TextEncoder();
const hex = b => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');
const sha = async s => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const b64 = s => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = s => atob(s.replace(/-/g, '+').replace(/_/g, '/'));

class Stop extends Error { constructor(status, message) { super(message); this.status = status; } }

export function createHandler({ store, env, fetch, now = () => Date.now() }) {
  const secretFor = role => (role === 'admin' ? env.ADMIN_PASSWORD : env.VIEW_PASSCODE);
  // Changing a passcode signs everyone with the old one out.
  async function mac(role, body) {
    const key = await crypto.subtle.importKey('raw', enc.encode(await sha(`${env.SIGNING_KEY}|${role}|${secretFor(role)}`)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return hex(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
  }
  async function issue(role) {
    const body = b64(JSON.stringify({ r: role, e: now() + (role === 'admin' ? 12 * 3600e3 : 30 * 86400e3) }));
    return `${body}.${await mac(role, body)}`;
  }
  async function roleOf(token) {
    try {
      const [body, sig] = String(token || '').split('.'), p = JSON.parse(unb64(body));
      if (!['view', 'admin'].includes(p.r) || !secretFor(p.r) || p.e < now()) return null;
      return (await sha(sig)) === (await sha(await mac(p.r, body))) ? p.r : null;
    } catch { return null; }
  }
  async function signIn(role, given, client) {
    const real = secretFor(role), min = role === 'admin' ? 10 : 6;
    if (!real || real.length < min) throw new Stop(503, 'The dashboard passcodes have not been set up yet.');
    const id = await sha('client:' + client);
    if ((await store.failures(id)) >= 10 || (await store.failures('everyone')) >= 200) throw new Stop(429, 'Too many tries. Wait 15 minutes and try again.');
    if ((await sha(String(given ?? ''))) !== (await sha(real))) {
      await store.countFailure(id); await store.countFailure('everyone');
      throw new Stop(401, role === 'admin' ? 'That admin password is not right.' : 'That passcode is not right.');
    }
    return { token: await issue(role), role };
  }

  // ---- reading the reconciliation app ----
  const place = { url: env.SOURCE_URL, key: env.SOURCE_KEY, username: env.SOURCE_USERNAME };
  async function source(action, payload, token) {
    if (!SOURCE_ACTIONS.has(action)) throw new Error('Read-only: this action is not allowed.');
    const r = await fetch(place.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: place.key, ...(token ? { 'x-app-session': token } : {}) },
      body: JSON.stringify({ action, payload }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Stop(r.status, body.error || `The reconciliation app answered ${r.status}.`);
    return body;
  }
  async function sourceToken(state, fresh) {
    if (!fresh && state.source_token && Date.parse(state.source_token_expires) > now() + 300e3) return state.source_token;
    if (!place.url || !place.username || !env.SOURCE_PIN) throw new Stop(503, 'Waiting for the Dashboard login for the reconciliation app.');
    try {
      const s = await source('login', { username: place.username, secret: env.SOURCE_PIN });
      await store.patchState({ source_token: s.token, source_token_expires: s.expires_at });
      return s.token;
    } catch (e) {
      // Repeated wrong PINs would lock the account, so wait before trying again.
      if (e.status === 401 || e.status === 429) await store.patchState({ blocked_until: new Date(now() + 20 * 60e3).toISOString() });
      throw new Stop(e.status || 502, `Could not sign in to the reconciliation app: ${e.message}`);
    }
  }
  const slim = s => ({
    id: s.id, press: s.press, customer: s.customer, po: s.po, run_number: s.run_number, hpp_date: s.hpp_date, employee: s.employee,
    headcount: s.headcount, units_per_case: s.units_per_case, measurement_mode: s.measurement_mode, status: s.status, review_state: s.review_state,
    void_state: s.void_state, facility: s.facility, created_at: s.created_at, updated_at: s.updated_at, submitted_at: s.submitted_at, revision: s.revision,
    // A pallet handed off to another run is on both sheets; it counts for the operator who finishes it.
    incoming: (s.incoming || []).filter(i => !s.handoff?.rows?.[i.id]?.given).map(i => ({ item_code: i.item_code, pallet_id: i.pallet_id, lot_number: i.lot_number, cases_received: i.cases_received })),
    finished: (s.finished || []).map(f => ({ pallet_id: f.pallet_id, full_cases: f.full_cases, completion_time: f.completion_time })),
  });
  // Which presses are down now: a stop with no end. No reasons or names leave the app with it.
  async function readDowntime(token) {
    const got = await source('plan_list', { facility: 'Arlington', downtime: true }, token);
    if (!Array.isArray(got.rows)) throw new Error('unexpected answer');
    await store.saveDowntimes(got.rows.filter(d => !d.ended_at).map(d => ({ press: d.press, started_at: d.started_at, test: !!got.test })), got.now);
  }
  // The reconciliation app calls this the moment a press stops or runs again. The signal carries no data, only the
  // fingerprint of the dashboard's current session there, so nobody else can set off a reading.
  async function signalled(key) {
    const s = await store.state();
    if (!key || !s.source_token || (await sha(s.source_token)) !== key) throw new Stop(403, 'Not allowed.');
    Object.assign(place, { url: s.source_url || place.url, key: s.source_key || place.key });
    await readDowntime(s.source_token);
    return { ok: true };
  }
  async function sync() {
    if (!(await store.claimSync())) return { skipped: true };
    try {
      const state = await store.state();
      Object.assign(place, { url: state.source_url || place.url, key: state.source_key || place.key, username: state.source_username || place.username });
      let token = await sourceToken(state), list;
      try { list = await source('list', { facility: 'Arlington' }, token); }
      catch (e) {
        if (e.status !== 401) throw e;
        token = await sourceToken(state, true); list = await source('list', { facility: 'Arlington' }, token);
      }
      if (!Array.isArray(list.sheets)) throw new Stop(502, 'The reconciliation app sent an unexpected answer.');
      const oldest = now() - KEEP_DAYS * 86400e3, recent = list.sheets.filter(s => Date.parse(s.hpp_date || s.updated_at) >= oldest || Date.parse(s.updated_at) >= oldest);
      const have = await store.versions();
      const changed = recent.filter(s => Date.parse(have.get(s.id) || 0) !== Date.parse(s.updated_at)).sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
      const take = changed.slice(0, MAX_PER_RUN), done = [];
      let failed = '';
      for (let i = 0; i < take.length && !failed; i += 5) {
        const got = await Promise.allSettled(take.slice(i, i + 5).map(s => source('get', { id: s.id }, token)));
        for (const g of got) if (g.status === 'fulfilled' && g.value.sheet) done.push(slim(g.value.sheet)); else failed ||= g.reason?.message || 'unreadable answer';
      }
      if (done.length) await store.saveSheets(done);
      // A sheet that was voided drops off the list, so it drops off here too.
      if (list.sheets.length && list.sheets.length < 5000) {
        const live = new Set(list.sheets.map(s => s.id)), gone = [...have.keys()].filter(id => !live.has(id));
        if (gone.length) await store.removeSheets(gone);
      }
      await store.addEmployees([...new Map(done.map(s => [nameKey(s.employee), String(s.employee || '').trim()])).entries()].filter(([k]) => k));
      // The breaks are read again in full each time, so a cancelled or corrected one is right on the next refresh.
      let breaks, people;
      try {
        const got = await source('plan_list', { facility: 'Arlington', breaks: true, people: true, from: new Date(oldest).toISOString().slice(0, 10) }, token);
        if (Array.isArray(got.people)) people = got.people.map(p => ({ name: p.name, shift: p.shift, names: p.names }));
        if (Array.isArray(got.breaks)) breaks = got.breaks.map(b => ({ press: b.press, shift: b.shift, shift_date: b.shift_date, kind: b.kind, minutes: b.minutes, started_at: b.started_at }));
      } catch (e) { failed ||= `breaks: ${e.message}`; }
      // Normally signalled at once; this catches a signal that was missed.
      try { await readDowntime(token); } catch (e) { failed ||= `downtime: ${e.message}`; }
      const pending = changed.length - done.length;
      await store.patchState({ ...(breaks ? { breaks } : {}), ...(people ? { people } : {}), last_ok: new Date(now()).toISOString(), last_error: failed ? `Some data could not be read and will be tried again (${failed}).`.slice(0, 300) : null, pending, running_until: new Date(0).toISOString() });
      return { ok: true, updated: done.length, pending };
    } catch (e) {
      await store.patchState({ last_error: String(e.message || e).slice(0, 300), running_until: new Date(0).toISOString() });
      throw e;
    }
  }

  // ---- saving master data ----
  const text = (v, max = 200) => { const s = String(v ?? '').trim(); if (s.length > max) throw new Stop(400, 'That text is too long.'); return s || null; };
  const number = (v, label) => {
    if (v === null || v === undefined || String(v).trim() === '') return null;
    const n = Number(String(v).replace(/,/g, ''));
    if (!Number.isFinite(n) || n <= 0 || n > 1e6) throw new Stop(400, `${label} must be a number above zero.`);
    return n;
  };
  const nameKey = s => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  const itemKey = s => String(s ?? '').toUpperCase().replace(/\s+/g, '');
  const shiftOf = v => { if (v === null || v === undefined || v === '') return null; if (![1, 2, 3].includes(+v)) throw new Stop(400, 'Choose shift 1, 2 or 3.'); return +v; };
  // same_as must point at a real, different row that is not itself a pointer.
  function checkLink(rows, keyName, key, link, what) {
    if (!link) return null;
    if (link === key) throw new Stop(400, `A ${what} cannot be the same as itself.`);
    const target = rows.find(r => r[keyName] === link);
    if (!target) throw new Stop(400, `There is no ${what} "${link}" to match.`);
    if (target.same_as) throw new Stop(400, `"${link}" is already matched to "${target.same_as}". Use that one.`);
    if (rows.some(r => r.same_as === key)) throw new Stop(400, `Other rows are matched to "${key}", so it has to stay the main one.`);
    return link;
  }
  const saves = {
    async product(p) {
      const item_code = itemKey(p.item_code); if (!item_code || item_code.length > 200) throw new Stop(400, 'Enter an item code.');
      const row = { item_code, description: text(p.description), customer: text(p.customer), notes: text(p.notes, 500), lbs_per_case: number(p.lbs_per_case, 'Lbs per case'), lbs_per_unit: number(p.lbs_per_unit, 'Lbs per unit') };
      for (const v of [425, 350]) { row[`cph_${v}`] = number(p[`cph_${v}`], 'Cycles per hour'); row[`fill_${v}`] = number(p[`fill_${v}`], 'Lbs per cycle'); row[`labor_${v}`] = number(p[`labor_${v}`], 'Labor'); }
      row.cph_press4 = number(p.cph_press4, 'Press 4 cycles per hour');
      row.same_as = checkLink(await store.all('products'), 'item_code', item_code, itemKey(p.same_as) || null, 'product');
      return store.upsert('products', 'item_code', row);
    },
    async employee(p) {
      const name = text(p.name, 100), name_key = nameKey(name); if (!name_key) throw new Stop(400, 'Enter a name.');
      const row = { name_key, name, shift: shiftOf(p.shift), verified: !!p.verified };
      row.same_as = checkLink(await store.all('employees'), 'name_key', name_key, nameKey(p.same_as) || null, 'employee');
      if (row.verified && !row.shift && !row.same_as) throw new Stop(400, 'Choose a shift before verifying.');
      return store.upsert('employees', 'name_key', row);
    },
    async override(p) {
      if (!/^[0-9a-f-]{36}$/i.test(p.sheet_id || '')) throw new Stop(400, 'Sheet not found.');
      return store.upsert('sheet_overrides', 'sheet_id', { sheet_id: p.sheet_id, excluded: !!p.excluded, shift: shiftOf(p.shift), note: text(p.note, 300) });
    },
  };

  const status = s => ({ last_ok: s.last_ok, last_try: s.last_try, error: s.last_error, pending: s.pending });
  async function route(body, req) {
    const { action } = body;
    if (action === 'sync' && req.cronKey) {
      const s = await store.state();
      if ((await sha(req.cronKey)) !== (await sha(s.cron_key))) throw new Stop(403, 'Not allowed.');
      return sync();
    }
    if (action === 'downtime') return signalled(req.signalKey);
    if (action === 'unlock') return signIn('view', body.passcode, req.client);
    if (action === 'admin') return signIn('admin', body.password, req.client);
    const role = await roleOf(req.token);
    if (!role) throw new Stop(401, 'Enter the passcode to continue.');
    if (action === 'downtimes') return { now: new Date(now()).toISOString(), downtimes: (await store.state()).downtimes || [] };
    if (action === 'data') {
      const from = new Date(body.from), to = new Date(body.to);
      if (!(from < to) || to - from > 62 * 86400e3) throw new Stop(400, 'Choose a shorter date range.');
      let s = await store.state();
      // Backup for the timer: if it is late, the first visitor brings the data up to date.
      if (!s.last_try || now() - Date.parse(s.last_try) > STALE_MINUTES * 60e3) { try { await sync(); } catch { /* shown through status */ } s = await store.state(); }
      const [sheets, products, employees, overrides] = await Promise.all([store.sheets(from.toISOString(), to.toISOString()), store.all('products'), store.all('employees'), store.all('sheet_overrides')]);
      return { role, now: new Date(now()).toISOString(), status: status(s), sheets, products, employees, overrides, breaks: s.breaks || [], people: s.people || [], downtimes: s.downtimes || [] };
    }
    if (role !== 'admin') throw new Stop(403, 'Sign in as admin to make changes.');
    if (action === 'save' && Object.hasOwn(saves, body.kind)) return { row: await saves[body.kind](body.row || {}) };
    if (action === 'sync') {
      // Always 502 here: a 401 from the reconciliation app must not sign the admin out of the dashboard.
      let r; try { r = await sync(); } catch (e) { throw new Stop(502, e.message); }
      return { ...r, status: status(await store.state()) };
    }
    throw new Stop(400, 'Unknown request.');
  }

  return async request => {
    const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-dashboard-token', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'X-Content-Type-Options': 'nosniff' };
    const reply = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (request.method !== 'POST') return reply({ error: 'POST required.' }, 405);
    try {
      const raw = await request.text(); if (raw.length > 20000) throw new Stop(413, 'Request too large.');
      let body; try { body = JSON.parse(raw); } catch { throw new Stop(400, 'Unreadable request.'); }
      if (!body || typeof body !== 'object') throw new Stop(400, 'Unreadable request.');
      const h = request.headers;
      return reply(await route(body, { token: h.get('x-dashboard-token'), cronKey: h.get('x-cron-key'), signalKey: h.get('x-signal-key'), client: h.get('cf-connecting-ip') || h.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown' }));
    } catch (e) {
      if (e instanceof Stop) return reply({ error: e.message }, e.status);
      console.error(e); return reply({ error: 'Something went wrong. Please try again.' }, 500);
    }
  };
}

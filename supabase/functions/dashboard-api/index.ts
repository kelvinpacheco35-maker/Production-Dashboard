import { createClient } from 'npm:@supabase/supabase-js@2.57.0';
import { createHandler } from './handler.js';

const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const db = createClient(Deno.env.get('SUPABASE_URL')!, key, { auth: { persistSession: false, autoRefreshToken: false } });
const ok = <T>({ data, error }: { data: T; error: { message: string } | null }): T => { if (error) throw new Error(error.message); return data; };
// The API returns at most 1,000 rows at a time.
async function pages(build: (a: number, b: number) => PromiseLike<any>) {
  const out: any[] = [];
  for (let a = 0; ; a += 1000) { const rows = ok(await build(a, a + 999)) as any[]; out.push(...rows); if (rows.length < 1000) return out; }
}
const order: Record<string, string> = { products: 'item_code', employees: 'name_key', sheet_overrides: 'sheet_id' };

const store = {
  state: async () => ok(await db.from('sync_state').select('*').eq('id', 1).single()) as any,
  patchState: async (p: object) => { ok(await db.from('sync_state').update(p).eq('id', 1).select('id')); },
  // Only a newer reading replaces the list, so two signals at once cannot leave the older one.
  saveDowntimes: async (rows: object[], at: string) => { ok(await db.from('sync_state').update({ downtimes: rows, downtimes_at: at }).eq('id', 1).lt('downtimes_at', at).select('id')); },
  claimSync: async () => ok(await db.rpc('claim_sync')) as boolean,
  versions: async () => new Map((await pages((a, b) => db.from('sheets').select('id,updated_at').order('id').range(a, b))).map(r => [r.id, r.updated_at])),
  saveSheets: async (rows: any[]) => { ok(await db.from('sheets').upsert(rows.map(s => ({ id: s.id, created_at: s.created_at, updated_at: s.updated_at, data: s, synced_at: new Date().toISOString() }))).select('id')); },
  removeSheets: async (ids: string[]) => { for (let i = 0; i < ids.length; i += 100) ok(await db.from('sheets').delete().in('id', ids.slice(i, i + 100)).select('id')); },
  sheets: async (from: string, to: string) => (await pages((a, b) => db.from('sheets').select('data').gte('created_at', from).lt('created_at', to).order('created_at').order('id').range(a, b))).map(r => r.data),
  all: (t: string) => pages((a, b) => db.from(t).select('*').order(order[t]).range(a, b)),
  upsert: async (t: string, k: string, row: any) => {
    const before = ok(await db.from(t).select('*').eq(k, row[k]).maybeSingle());
    const after = ok(await db.from(t).upsert({ ...row, updated_at: new Date().toISOString() }).select('*').single());
    ok(await db.from('change_log').insert({ kind: t, key: row[k], before, after }).select('id'));
    return after;
  },
  addEmployees: async (list: [string, string][]) => { if (list.length) ok(await db.from('employees').upsert(list.map(([name_key, name]) => ({ name_key, name })), { onConflict: 'name_key', ignoreDuplicates: true }).select('name_key')); },
  failures: async (id: string) => { const r: any = ok(await db.from('login_attempts').select('*').eq('client_hash', id).maybeSingle()); return r && Date.parse(r.window_started) > Date.now() - 900e3 ? r.attempts : 0; },
  countFailure: async (id: string) => { ok(await db.rpc('count_failure', { p_client: id })); },
};

Deno.serve(createHandler({
  store, fetch,
  env: {
    SIGNING_KEY: key,
    VIEW_PASSCODE: Deno.env.get('VIEW_PASSCODE'), ADMIN_PASSWORD: Deno.env.get('ADMIN_PASSWORD'),
    SOURCE_PIN: Deno.env.get('RECON_PIN'), // the address and username come from sync_state
  },
}));

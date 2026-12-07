// Upstack admin page: manage Salon Hub customers (plans, payments, space used, suspend).
//   node admin/server.mjs            -> real project (needs admin/settings.local.json)
//   node admin/server.mjs --local    -> throw-away in-memory test database (nothing real touched)
// Runs only on this PC (127.0.0.1). Open http://localhost:5055 and sign in with your admin password.
import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { createRequire } from 'module';
import { fileURLToPath, pathToFileURL } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const LOCAL = process.argv.includes('--local');
let cfg = { password: 'test', port: 5055 };
if (!LOCAL) {
  const f = path.join(here, 'settings.local.json');
  if (!fs.existsSync(f)) { console.error('Missing admin/settings.local.json (copy settings.example.json and fill it in).'); process.exit(1); }
  cfg = { port: 5055, ...JSON.parse(fs.readFileSync(f, 'utf8')) };
  if (!cfg.password || cfg.password.length < 8) { console.error('Password in settings.local.json must be at least 8 characters.'); process.exit(1); }
  if (!cfg.projectRef || !/^sbp_/.test(cfg.accessToken || '')) { console.error('settings.local.json needs projectRef and a Supabase accessToken (starts with sbp_).'); process.exit(1); }
}
const setupSql = fs.readFileSync(path.join(here, 'setup.sql'), 'utf8');

// ---- database access: real project (Supabase management API) or local test database ----
let query;
if (LOCAL) {
  const require = createRequire(path.join(here, '..', 'local-db', 'package.json'));
  const { PGlite } = await import(pathToFileURL(require.resolve('@electric-sql/pglite')).href);
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create schema salon_pearl; create table salon_pearl.sales as select generate_series(1,5000) id, repeat('x',50) note;
    create schema salon_glow;  create table salon_glow.sales as select generate_series(1,500) id, repeat('x',50) note;
    grant usage on schema salon_pearl, salon_glow to anon, authenticated;
    create schema public_demo;`);
  query = async (sql) => { const r = await db.exec(sql); const last = r[r.length - 1]; return last?.rows ?? []; };
} else {
  query = async (sql) => {
    const r = await fetch(`https://api.supabase.com/v1/projects/${cfg.projectRef}/database/query`, {
      method: 'POST', headers: { Authorization: `Bearer ${cfg.accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: sql }),
    });
    const t = await r.text();
    if (!r.ok) throw new Error(`Supabase said ${r.status}: ${t.slice(0, 300)}`);
    return JSON.parse(t);
  };
}
const lit = (v) => (v === null || v === undefined || v === '' ? 'null' : `'${String(v).replace(/'/g, "''")}'`);
const int = (v) => { const n = Number(v); if (!Number.isInteger(n)) throw new Error('A whole number is needed.'); return n; };
const date = (v) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v || ''))) throw new Error('Date must look like 2026-12-31.'); return `'${v}'`; };
const SCHEMA = /^salon_[a-z0-9_]{2,40}$/;

await query(setupSql);
if (LOCAL) { // test database starts with the two fake salons listed
  await query(`insert into admin.customers (name, schema_name, plan_id, is_test, paid_until) select 'Pearl Salon (test)', 'salon_pearl', 2, true, current_date + 20 on conflict do nothing;
               insert into admin.customers (name, schema_name, plan_id, is_test, paid_until) select 'Glow Studio (test)', 'salon_glow', 1, true, current_date - 3 on conflict do nothing;`);
}

// ---- actions ----
const STATE_SQL = `select c.*, p.name plan_name, p.monthly_kes,
   (select coalesce(sum(amount_kes),0) from admin.payments x where x.customer_id = c.id) total_paid,
   coalesce((select sum(pg_total_relation_size(r.oid)) from pg_class r join pg_namespace n on n.oid = r.relnamespace where n.nspname = c.schema_name and r.relkind in ('r','m')), 0)::bigint as bytes,
   exists (select 1 from pg_namespace n where n.nspname = c.schema_name) as schema_ok,
   case when c.suspended then 'suspended' when c.paid_until is null then 'unpaid'
        when c.paid_until < current_date then 'overdue' when c.paid_until <= current_date + 7 then 'due soon' else 'active' end as status
 from admin.customers c left join admin.plans p on p.id = c.plan_id order by c.is_test, c.name`;
async function state() {
  const customers = await query(STATE_SQL);
  const plans = await query('select * from admin.plans order by monthly_kes');
  const db = await query('select pg_database_size(current_database())::bigint as bytes');
  return { customers: customers.map((c) => ({ ...c, bytes: Number(c.bytes), total_paid: Number(c.total_paid) })), plans, dbBytes: Number(db[0].bytes), limitBytes: 500 * 1024 * 1024, local: LOCAL };
}
const body = {
  async saveCustomer(b) {
    const schema = String(b.schema_name || '').trim();
    if (!SCHEMA.test(schema)) throw new Error('Section name must look like salon_pearl (letters, numbers, _).');
    if (!String(b.name || '').trim()) throw new Error('Give the salon a name.');
    if (!(await query(`select 1 from pg_namespace where nspname = ${lit(schema)}`)).length) throw new Error(`There is no section called ${schema} in the database yet. Build it first (supabase/salons/make-salon-sql.mjs).`);
    const f = [lit(b.name), lit(schema), lit(b.owner_name), lit(b.owner_phone), lit(b.owner_email), b.plan_id ? int(b.plan_id) : 'null', b.is_test ? 'true' : 'false', lit(b.notes)];
    if (b.id) await query(`update admin.customers set name=${f[0]}, schema_name=${f[1]}, owner_name=${f[2]}, owner_phone=${f[3]}, owner_email=${f[4]}, plan_id=${f[5]}, is_test=${f[6]}, notes=${f[7]} where id=${int(b.id)}`);
    else await query(`insert into admin.customers (name, schema_name, owner_name, owner_phone, owner_email, plan_id, is_test, notes) values (${f.join(', ')})`);
  },
  async addPayment(b) {
    const id = int(b.customer_id), months = int(b.months || 1);
    await query(`insert into admin.payments (customer_id, amount_kes, paid_on, months, mpesa_code, note) values (${id}, ${int(b.amount_kes)}, ${date(b.paid_on)}, ${months}, ${lit(b.mpesa_code)}, ${lit(b.note)});
      update admin.customers set paid_until = (greatest(coalesce(paid_until, current_date), current_date) + (${months} || ' months')::interval)::date where id = ${id};`);
  },
  async payments(b) { return query(`select * from admin.payments where customer_id = ${int(b.customer_id)} order by paid_on desc, id desc`); },
  async suspend(b) {
    const id = int(b.id);
    const row = (await query(`select schema_name from admin.customers where id = ${id}`))[0];
    if (!row || !SCHEMA.test(row.schema_name)) throw new Error('Unknown customer.');
    const s = row.schema_name;
    // "Paused" = the salon's section is closed to the public API; reactivating opens it again. Data is never touched.
    await query(b.suspended
      ? `revoke usage on schema ${s} from anon, authenticated; update admin.customers set suspended = true where id = ${id};`
      : `grant usage on schema ${s} to anon, authenticated; update admin.customers set suspended = false where id = ${id};`);
  },
  async savePlan(b) { await query(`insert into admin.plans (name, monthly_kes) values (${lit(b.name)}, ${int(b.monthly_kes)}) on conflict (name) do update set monthly_kes = excluded.monthly_kes`); },
};
const routes = { 'POST /api/customer': body.saveCustomer, 'POST /api/payment': body.addPayment, 'POST /api/payments': body.payments, 'POST /api/suspend': body.suspend, 'POST /api/plan': body.savePlan };

// ---- tiny web server with a password ----
const sessions = new Set();
const same = (a, b) => { const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest(); return crypto.timingSafeEqual(x, y); };
const readJson = (req) => new Promise((res, rej) => { let d = ''; req.on('data', (c) => { d += c; if (d.length > 1e5) req.destroy(); }); req.on('end', () => { try { res(d ? JSON.parse(d) : {}); } catch (e) { rej(e); } }); });
const send = (res, code, obj, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers }); res.end(JSON.stringify(obj)); };
let fails = 0, lockUntil = 0;
http.createServer(async (req, res) => {
  try {
    if (req.headers.host && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host)) return send(res, 403, { error: 'Local only.' });
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(fs.readFileSync(path.join(here, 'index.html'))); }
    if (req.method === 'POST' && url.pathname === '/api/login') {
      if (Date.now() < lockUntil) return send(res, 429, { error: 'Too many wrong tries. Wait a minute.' });
      const b = await readJson(req);
      if (!same(b.password ?? '', cfg.password)) { if (++fails >= 5) { lockUntil = Date.now() + 60000; fails = 0; } return send(res, 401, { error: 'Wrong password.' }); }
      fails = 0; const t = crypto.randomBytes(24).toString('hex'); sessions.add(t);
      return send(res, 200, { ok: true }, { 'Set-Cookie': `admin=${t}; HttpOnly; SameSite=Strict; Path=/` });
    }
    const tok = /(?:^|;\s*)admin=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1];
    if (!tok || !sessions.has(tok)) return send(res, 401, { error: 'Sign in first.' });
    if (req.method === 'POST' && url.pathname === '/api/logout') { sessions.delete(tok); return send(res, 200, { ok: true }, { 'Set-Cookie': 'admin=; Max-Age=0; Path=/' }); }
    if (req.method === 'GET' && url.pathname === '/api/state') return send(res, 200, await state());
    const h = routes[`${req.method} ${url.pathname}`];
    if (!h) return send(res, 404, { error: 'Not found.' });
    const out = await h.call(body, await readJson(req));
    return send(res, 200, out ?? { ok: true });
  } catch (e) { send(res, 400, { error: e.message }); }
}).listen(cfg.port, '127.0.0.1', () => console.log(`Admin page ready: http://localhost:${cfg.port}${LOCAL ? '  (LOCAL TEST DATABASE, password "test")' : ''}`));

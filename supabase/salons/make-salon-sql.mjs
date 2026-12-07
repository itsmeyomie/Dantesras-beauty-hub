// One customer = one separate "section" (Postgres schema) inside the shared Supabase project.
// This script writes the SQL that builds one such section from the normal migrations (001-037…).
//
//   node supabase/salons/make-salon-sql.mjs <schema> [--blank] [--data "Pearl Salon" pearl.demo]
//
//   <schema>   salon_<letters/numbers/_>, e.g. salon_pearl      (never "public": that is the demo)
//   --blank    a real customer: no Dantesras service menu/prices, no fake data (default for real customers)
//   --data     a TEST salon: keeps the starter menu and adds fake clients/sales + demo logins
//              (display name, login email domain)
//
// Output (supabase/salons/out/): <schema>-1.sql, <schema>-2.sql [, <schema>-3-data.sql]
// Run them in order in the Supabase SQL editor. Each part starts by selecting the section, so nothing
// can land in another customer's tables.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const mig = path.join(root, 'supabase', 'migrations');
const out = path.join(here, 'out');

const args = process.argv.slice(2);
const S = args[0];
if (!S || !/^salon_[a-z0-9_]{2,40}$/.test(S)) { console.error('Give a schema name like salon_pearl (letters, numbers, _ only; must start with salon_).'); process.exit(1); }
const dataIdx = args.indexOf('--data');
const withData = dataIdx > -1;
const displayName = withData ? args[dataIdx + 1] : null;
const emailDomain = withData ? args[dataIdx + 2] : null;
if (withData && (!displayName || !emailDomain)) { console.error('--data needs a display name and an email domain, e.g. --data "Pearl Salon" pearl.demo'); process.exit(1); }

const header = (part) => `-- ${S}: part ${part}
-- Builds ONE customer section (schema "${S}"). Safe to read; see supabase/salons/make-salon-sql.mjs.
create schema if not exists ${S};
grant usage on schema ${S} to anon, authenticated, service_role;
alter default privileges in schema ${S} grant all on tables to anon, authenticated, service_role;
alter default privileges in schema ${S} grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema ${S} grant execute on functions to anon, authenticated, service_role;
set search_path = ${S}, extensions;

`;

function section(text, file) {
  let t = text.replace(/^﻿/, '');
  t = t.replace(/search_path\s*=\s*public\b/g, `search_path = ${S}`);          // every function's own search_path
  t = t.replace(/'public'/g, `'${S}'`);                                       // catalog look-ups (information_schema, pg_tables)
  t = t.replace(/dantesras-school-absent/g, `school-absent-${S}`);            // the daily job is per section
  t = t.replace(/\bpublic\.([a-z_]+)/g, `${S}.$1`);                           // explicit public.<name> references
  return t;
}
function check(sql, label) {
  // "public" may only remain as the built-in role name (revoke … from public, anon …)
  const bad = sql.split('\n').map((l, i) => [l, i + 1]).filter(([l]) => /\bpublic\b/i.test(l) && !/(from|to)\s+public\b/i.test(l) && !/^\s*--/.test(l));
  if (bad.length) { console.error(`${label}: leftover "public" would leak into the demo section:\n` + bad.slice(0, 8).map(([l, n]) => `  line ${n}: ${l.trim().slice(0, 120)}`).join('\n')); process.exit(1); }
}

const files = fs.readdirSync(mig).filter((f) => /^\d{3}_.*\.sql$/.test(f)).sort();
const read = (f) => {
  let t = fs.readFileSync(path.join(mig, f), 'utf8');
  if (!withData && f.startsWith('003_')) t = t.split('\n').slice(0, 19).join('\n') + '\n'; // blank: settings + owner row only, no Dantesras menu
  return `-- ##### ${f}\n${section(t, f)}\n`;
};
const a = files.filter((f) => parseInt(f) <= 19).map(read).join('\n');
const b = files.filter((f) => parseInt(f) > 19).map(read).join('\n');

fs.mkdirSync(out, { recursive: true });
const write = (name, sql) => { check(sql, name); fs.writeFileSync(path.join(out, name), sql); console.log(name, Math.round(sql.length / 1024) + ' KB'); };
write(`${S}-1.sql`, header('1 of ' + (withData ? 3 : 2)) + a);
write(`${S}-2.sql`, header('2 of ' + (withData ? 3 : 2)) + b);

if (withData) {
  const brand = (s) => s.replace(/Dantesras Beauty Hub/g, displayName).replace(/Owner \(Dantesras\)/g, `Owner (${displayName})`).replace(/@dantesras\.test/g, `@${emailDomain}`);
  const d = ['local-db/dummy-data.sql', 'local-db/dev-accounts.sql'].map((f) => `-- ##### ${f}\n${fs.readFileSync(path.join(root, f), 'utf8').replace(/^﻿/, '')}\n`).join('\n');
  write(`${S}-3-data.sql`, header('3 of 3 (fake data)') + brand(d));
}

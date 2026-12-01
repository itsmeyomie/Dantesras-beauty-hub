// =====================================================================
// DEMO on the phone (1 Dec 2026): a stylist goes Away for 2 hours, has an emergency, and comes back to work, in the TEST copy of the app
// ("Dantesras TEST") against the computer's test database, with test logins only.
// No screenshots are taken. Slowed down so a person can watch the phone.
// WhatsApp / share / print screens are only opened and closed again (Back) – nothing is sent or printed.
//
//   adb reverse tcp:54321 tcp:54321 && node device-tests/away-on-phone.mjs
// =====================================================================
import { execFileSync } from 'node:child_process';
import { _android } from 'playwright';

const PKG = 'ke.dantesras.app.test';
const BASE = 'http://localhost';
const API = 'http://localhost:54321/rest/v1';
const PW = 'test1234';
const SLOW = Number(process.env.SLOW ?? 1500);
const ADB = `${process.env.LOCALAPPDATA}/Android/Sdk/platform-tools/adb.exe`;
const results = [];
const tag = Date.now().toString(36).slice(-4);

const [device] = await _android.devices();
if (!device) throw new Error('No phone found (adb devices)');
console.log('Phone:', device.model());

// ----- test database -----
const tokens = {};
async function token(email) {
  return (tokens[email] ??= (await (await fetch(`${API}/rpc/staff_login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_email: email, p_password: PW }) })).json()).token);
}
async function db(path, body, { method = 'POST', as = 'owner@dantesras.test', prefer = 'return=representation' } = {}) {
  const r = await fetch(`${API}/${path}`, { method, headers: { 'Content-Type': 'application/json', 'x-staff-token': await token(as), Prefer: prefer }, body: body && JSON.stringify(body) });
  const t = await r.text();
  if (!r.ok) throw new Error(`${path}: ${t}`);
  return t ? JSON.parse(t) : null;
}
const staffId = async (name) => (await db(`staff?select=id&name=eq.${encodeURIComponent(name)}`, undefined, { method: 'GET' }))[0].id;
const unpaid = async (id) => Number((await db(`v_staff_balances?select=unpaid&staff_id=eq.${id}`, undefined, { method: 'GET' }))[0].unpaid);
const ksh = (n) => 'KSh ' + Math.round(n).toLocaleString('en-KE');

// ----- phone helpers -----
let page;
async function launch() {
  await device.shell(`am force-stop ${PKG}`);
  await device.shell(`pm clear ${PKG}`);
  await device.shell(`monkey -p ${PKG} -c android.intent.category.LAUNCHER 1`);
  page = await (await device.webView({ pkg: PKG }, { timeout: 30_000 })).page();
  page.setDefaultTimeout(20_000);
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(1500);
}
const view = () => page.locator('ion-router-outlet .ion-page:not(.ion-page-hidden)').last();
const modal = () => page.locator('ion-modal.show-modal').last();
const pause = (ms = SLOW) => page.waitForTimeout(ms);
async function step(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log('  ✔', name); }
  catch (e) { results.push({ name, ok: false, err: String(e.message ?? e).split('\n')[0] }); console.log('  ✘', name, '–', String(e.message ?? e).split('\n')[0]); }
}
async function fill(scope, label, value) {
  const el = await scope.locator('ion-input, ion-textarea').filter({ hasText: label }).first().locator('input, textarea').first().elementHandle();
  if (!el) throw new Error('no field ' + label);
  await el.fill(value);
  await el.evaluate((e) => e.dispatchEvent(new Event('change', { bubbles: true })));
}
async function signIn(email) {
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.goto(`${BASE}/staff/sign-in`);
  await view().getByTestId('su-email').fill(email);
  await view().getByTestId('su-password').fill(PW);
  await view().getByTestId('su-submit').click();
  await page.waitForFunction(() => !location.pathname.includes('sign-in'), null, { timeout: 20_000 });
  await pause();
}
async function go(url) {
  await page.goto(`${BASE}${url}`);
  await pause(900);
}
async function expectText(loc, text, tries = 40) {
  for (let i = 0; i < tries; i++) {
    if ((await loc.count()) && ((await loc.first().textContent()) ?? '').includes(text)) return;
    await page.waitForTimeout(500);
  }
  throw new Error(`expected "${text}", found "${(await loc.count()) ? (await loc.first().textContent())?.trim() : 'nothing'}"`);
}
/** which app / screen is in front of the phone now */
function front() {
  const out = execFileSync(ADB, ['shell', 'dumpsys', 'window'], { encoding: 'utf8' });
  return (out.match(/mCurrentFocus=.*\{[^ ]+ [^ ]+ ([^}\s]+)\}/) ?? [])[1] ?? '';
}
/** tap a button that leaves our app; check what opened; go Back to our app */
async function opensOutside(click, expect) {
  await click();
  let seen = '';
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 500));
    seen = front();
    if (seen && !seen.startsWith(PKG + '/')) break;
  }
  await new Promise((r) => setTimeout(r, SLOW * 1.5)); // let the person see it
  for (let i = 0; i < 4 && !front().startsWith(PKG + '/'); i++) {
    execFileSync(ADB, ['shell', 'input', 'keyevent', 'KEYCODE_BACK']);
    await new Promise((r) => setTimeout(r, 900));
  }
  if (!expect.test(seen)) throw new Error(`expected ${expect}, the phone showed ${seen || 'nothing new'}`);
  console.log('     opened:', seen.split('/')[0]);
}

const wanjiku = await staffId('Wanjiku Kamau');
const sql = async (q) => (await (await fetch('http://localhost:54321/console/sql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sql: q }) })).json()).rows;
await sql(`delete from staff_away; delete from staff_off`);
const kenyaTime = (plusHours) => new Date(Date.now() + plusHours * 3600000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' });
const guest = `Needs Stylist ${tag}`;
await db('bookings', { channel: 'salon', duration_min: 60, status: 'booked', scheduled_at: new Date(Date.now() + 30 * 60000).toISOString(), guest_name: guest });
await launch();

console.log('\nWanjiku goes away for 2 hours (bank)');
await signIn('stylist@dantesras.test');
await step('My profile → Away for a few hours: back at +2h, note "Bank" → "Away … – …" shows', async () => {
  await go('/me');
  const box = view().getByTestId('time-off');
  await box.scrollIntoViewIfNeeded();
  await pause(SLOW);
  await box.getByTestId('away-to').fill(kenyaTime(2));
  await box.getByTestId('away-note').fill('Bank');
  await pause(SLOW * 2);
  await box.getByTestId('away-save').click();
  const alertBtn = page.locator('ion-alert').getByRole('button', { name: 'Go away anyway' });
  await alertBtn.waitFor({ timeout: 2500 }).then(() => alertBtn.click()).catch(() => undefined);
  await box.getByTestId('away-row').waitFor();
  await pause(SLOW * 3);
});
await step('Reception: the team board shows Wanjiku as Away', async () => {
  await signIn('reception@dantesras.test');
  await go('/desk');
  const board = view().getByTestId('team-board');
  const w = board.locator(`[data-testid="team-${wanjiku}"]`);
  await w.waitFor();
  if ((await w.getAttribute('data-state')) !== 'away') throw new Error('state is ' + (await w.getAttribute('data-state')));
  await board.scrollIntoViewIfNeeded();
  await pause(SLOW * 4);
});
await step('Assigning: Wanjiku is greyed out and cannot be picked', async () => {
  await view().locator('.p-card.p-row').filter({ hasText: guest }).getByRole('button', { name: 'Assign' }).click();
  const sheet = page.getByTestId('assign-sheet');
  await sheet.waitFor();
  const b = sheet.getByTestId(`assign-${wanjiku}`);
  await b.waitFor();
  if (!(await b.isDisabled())) throw new Error('can be picked');
  await pause(SLOW * 4);
});

console.log('\nShe is back early');
await step('Back to work: she is Free again on the board; the owner is told', async () => {
  await signIn('stylist@dantesras.test');
  await go('/me');
  await view().getByTestId('away-back').first().click();
  await view().getByTestId('away-row').first().waitFor({ state: 'detached' }).catch(() => undefined);
  await pause(SLOW * 2);
  const n = await sql(`select 1 from notifications where title like 'Wanjiku Kamau is back to work%'`);
  if (!n.length) throw new Error('no alert');
  await signIn('reception@dantesras.test');
  await go('/desk');
  const w = view().getByTestId('team-board').locator(`[data-testid="team-${wanjiku}"]`);
  await w.waitFor();
  if ((await w.getAttribute('data-state')) === 'away') throw new Error('still away');
  await pause(SLOW * 3);
});

console.log('\nEmergency');
await step('"Leaving now – emergency" → Left for the day; owner alerted; she then comes back', async () => {
  await signIn('stylist@dantesras.test');
  await go('/me');
  const box = view().getByTestId('time-off');
  await box.getByTestId('away-emergency').scrollIntoViewIfNeeded();
  await pause(SLOW);
  await box.getByTestId('away-emergency').click();
  await page.locator('ion-alert').getByRole('button', { name: 'Yes, leaving' }).click();
  const alertBtn = page.locator('ion-alert').getByRole('button', { name: 'Go away anyway' });
  await alertBtn.waitFor({ timeout: 2500 }).then(() => alertBtn.click()).catch(() => undefined);
  await box.getByTestId('away-row').waitFor();
  await pause(SLOW * 3);
  const n = await sql(`select 1 from notifications where title like 'Wanjiku Kamau left%'`);
  if (!n.length) throw new Error('no alert');
  await box.getByTestId('away-back').first().click();
  await pause(SLOW * 2);
});

await sql(`delete from staff_away; delete from staff_off`);
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} passed`);
for (const r of bad) console.log('  ✘', r.name, '–', r.err);
process.exit(bad.length ? 1 : 0);

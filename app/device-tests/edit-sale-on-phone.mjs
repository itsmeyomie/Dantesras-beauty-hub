// =====================================================================
// DEMO on the phone (1 Dec 2026): a stylist fixes a mistake on a completed sale, in the TEST copy of the app
// ("Dantesras TEST") against the computer's test database, with test logins only.
// No screenshots are taken. Slowed down so a person can watch the phone.
// WhatsApp / share / print screens are only opened and closed again (Back) – nothing is sent or printed.
//
//   adb reverse tcp:54321 tcp:54321 && node device-tests/edit-sale-on-phone.mjs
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
await launch();
const start = await unpaid(wanjiku);
if (start > 0) await db('staff_payouts', { staff_id: wanjiku, kind: 'payout', amount: start, method: 'cash', note: 'demo start' });
const guest = `Client E ${tag}`;
const [b] = await db('bookings', { channel: 'salon', duration_min: 60, status: 'in_progress', scheduled_at: new Date().toISOString(), guest_name: guest });
await db('booking_services', { booking_id: b.id, service_id: null, name: 'Knotless braids', price: 1600 });
await db('booking_staff', { booking_id: b.id, staff_id: wanjiku, part: 'main' });
const sheet = () => page.locator('ion-modal.show-modal').last();
const pb = () => view().getByTestId('pay-breakdown');

console.log('\nThe stylist checks out Client E (KSh 1,600) and types 500 for herself and 300 salon');
await signIn('stylist@dantesras.test');
await step('Checkout → Sale recorded (her earnings KSh 500)', async () => {
  await go(`/checkout?booking=${b.id}`);
  await view().getByTestId('pay-split').waitFor();
  await fill(view().getByTestId('pay-split'), 'My earnings (KSh)', '500');
  await fill(view().getByTestId('pay-split'), 'Salon (KSh)', '300');
  await fill(view().locator('app-payment-entry').first(), 'Amount', '1600');
  await pause(SLOW);
  await view().locator('ion-button').filter({ hasText: 'Complete sale' }).click();
  await view().getByText('Sale recorded').waitFor();
  if ((await unpaid(wanjiku)) !== 500) throw new Error('unpaid ' + (await unpaid(wanjiku)));
  await pause(SLOW * 2);
});

console.log('\nShe notices a mistake: it should have been 400');
await step('Edit amounts: shows 500 / salon 300 / owner 800; needs a reason', async () => {
  await view().getByTestId('co-edit-pay').click();
  await sheet().getByTestId('pe-salon').waitFor();
  await expectText(sheet().getByTestId('pe-owner'), 'KSh 800');
  await pause(SLOW * 2);
  await sheet().locator(`[data-testid^="pe-person-"]`).first().fill('400');
  await expectText(sheet().getByTestId('pe-owner'), 'KSh 900');
  await pause(SLOW * 2);
  await sheet().getByTestId('pe-save').click();
  await sheet().getByTestId('pe-error').waitFor();
  await pause(SLOW * 2);
});
await step('She gives the reason and saves → her earnings drop to KSh 400', async () => {
  await sheet().getByTestId('pe-reason').fill('Typed 500, it was 400');
  await pause(SLOW);
  await sheet().getByTestId('pe-save').click();
  await page.locator('ion-toast').filter({ hasText: 'Amounts changed' }).last().waitFor();
  if ((await unpaid(wanjiku)) !== 400) throw new Error('unpaid ' + (await unpaid(wanjiku)));
  await go('/my-earnings');
  await expectText(pb().getByTestId('pb-unpaid'), 'KSh 400');
  await pause(SLOW * 3);
});
await step('The change is on record (history) when she opens Edit amounts again', async () => {
  await go('/receipts');
  await view().getByTestId('receipt-row').filter({ hasText: guest }).click();
  await page.getByTestId('receipt-edit-pay').click();
  await sheet().getByTestId('pe-history').first().waitFor();
  await expectText(sheet().getByTestId('pe-history'), 'Typed 500, it was 400');
  await pause(SLOW * 3);
});
await step('Owner: alert "Pay changed on a sale" with the reason', async () => {
  await signIn('owner@dantesras.test');
  await go('/notifications');
  const n = view().getByTestId('notifications');
  await expectText(n, 'Typed 500, it was 400');
  await pause(SLOW * 4);
});

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} passed`);
for (const r of bad) console.log('  ✘', r.name, '–', r.err);
process.exit(bad.length ? 1 : 0);

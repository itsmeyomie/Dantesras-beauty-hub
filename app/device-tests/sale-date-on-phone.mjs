// =====================================================================
// DEMO on the phone: a late entry. The owner lets one stylist change the date of a sale; she moves a sale to yesterday.
// TEST copy of the app, test database, test logins only. No screenshots. Slowed down so a person can watch.
//   adb reverse tcp:54321 tcp:54321 && node device-tests/sale-date-on-phone.mjs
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
const guest = `Client F ${tag}`;
const [b] = await db('bookings', { channel: 'salon', duration_min: 60, status: 'in_progress', scheduled_at: new Date().toISOString(), guest_name: guest });
await db('booking_services', { booking_id: b.id, service_id: null, name: 'Knotless braids', price: 1600 });
await db('booking_staff', { booking_id: b.id, staff_id: wanjiku, part: 'main' });
await db('rpc/backdate_set', { p_staff: wanjiku, p_allowed: false });
const sheet = () => page.locator('ion-modal.show-modal').last();
const openReceipt = async () => {
  await go('/receipts');
  await view().getByTestId('receipt-row').filter({ hasText: guest }).first().click();
  await sheet().getByTestId('receipt-pdf').waitFor();
};

console.log('\nThe stylist forgets Client F, then checks her out');
await signIn('stylist@dantesras.test');
await step('Checkout → Sale recorded (today)', async () => {
  await go(`/checkout?booking=${b.id}`);
  await view().getByTestId('pay-split').waitFor();
  await fill(view().getByTestId('pay-split'), 'My earnings (KSh)', '500');
  await fill(view().getByTestId('pay-split'), 'Salon (KSh)', '300');
  await fill(view().locator('app-payment-entry').first(), 'Amount', '1600');
  await pause(SLOW);
  await view().locator('ion-button').filter({ hasText: 'Complete sale' }).click();
  await view().getByText('Sale recorded').waitFor();
  await pause(SLOW * 2);
});
await step('She has no "Change sale date" button yet', async () => {
  await openReceipt();
  await pause(SLOW * 2);
  if (await page.getByTestId('receipt-change-date').count()) throw new Error('button is there');
});
console.log('\nThe owner allows her');
await step('Owner: Staff → Wanjiku → turns on "Can change the date of a sale"', async () => {
  await signIn('owner@dantesras.test');
  await go('/staff-list');
  await view().getByTestId('team-row').filter({ hasText: 'Wanjiku Kamau' }).click();
  await sheet().getByTestId('backdate-box').waitFor();
  await pause(SLOW * 2);
  await sheet().getByTestId('backdate-toggle').click();
  await page.locator('ion-toast').filter({ hasText: 'Allowed to change sale dates' }).last().waitFor();
  await pause(SLOW * 2);
});
console.log('\nNow she puts the sale on yesterday');
await step('Stylist: receipt → Change sale date → needs a reason → moved to yesterday', async () => {
  await signIn('stylist@dantesras.test');
  await openReceipt();
  await page.getByTestId('receipt-change-date').waitFor();
  await pause(SLOW * 2);
  await page.getByTestId('receipt-change-date').click();
  await sheet().getByTestId('sd-save').waitFor();
  await pause(SLOW * 2);
  await sheet().getByTestId('sd-save').click();
  await sheet().getByTestId('sd-error').waitFor();
  await pause(SLOW * 2);
  await sheet().getByTestId('sd-reason').fill('Forgot to check out yesterday');
  await pause(SLOW);
  await sheet().getByTestId('sd-save').click();
  await page.locator('ion-toast').filter({ hasText: 'Sale moved' }).last().waitFor();
  await pause(SLOW * 2);
});
await step('Receipts → Yesterday lists Client F; Today does not', async () => {
  await go('/receipts');
  await view().locator('ion-segment-button').filter({ hasText: 'Yesterday' }).click();
  await view().getByTestId('receipt-row').filter({ hasText: guest }).first().waitFor();
  await pause(SLOW * 3);
  await view().locator('ion-segment-button').filter({ hasText: 'Today' }).click();
  await pause(SLOW * 2);
  if (await view().getByTestId('receipt-row').filter({ hasText: guest }).count()) throw new Error('still under today');
});
await step('Owner: alert "Sale date changed" with the reason', async () => {
  await signIn('owner@dantesras.test');
  await go('/notifications');
  await expectText(view().getByTestId('notifications'), 'Forgot to check out yesterday');
  await pause(SLOW * 4);
});
await db('rpc/backdate_set', { p_staff: wanjiku, p_allowed: false });

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} passed`);
for (const r of bad) console.log('  ✘', r.name, '–', r.err);
process.exit(bad.length ? 1 : 0);

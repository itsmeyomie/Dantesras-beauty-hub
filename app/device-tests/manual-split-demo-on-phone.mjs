// =====================================================================
// DEMO on the phone (1 Dec 2026): the stylist types the split at checkout, in the TEST copy of the app
// ("Dantesras TEST") against the computer's test database, with test logins only.
// No screenshots are taken. Slowed down so a person can watch the phone.
// WhatsApp / share / print screens are only opened and closed again (Back) – nothing is sent or printed.
//
//   adb reverse tcp:54321 tcp:54321 && node device-tests/manual-split-demo-on-phone.mjs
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

const cat = (await db('service_categories?select=id&name=eq.Adult%20Hair', undefined, { method: 'GET' }))[0].id;
const wanjiku = await staffId('Wanjiku Kamau');
async function job(guest, price) {
  const [b] = await db('bookings', { channel: 'salon', duration_min: 60, status: 'in_progress', scheduled_at: new Date().toISOString(), guest_name: guest });
  await db('booking_services', { booking_id: b.id, service_id: null, name: 'Knotless braids', price });
  await db('booking_staff', { booking_id: b.id, staff_id: wanjiku, part: 'main' });
  return b.id;
}
void cat;

await launch();
const start = await unpaid(wanjiku);
if (start > 0) await db('staff_payouts', { staff_id: wanjiku, kind: 'payout', amount: start, method: 'cash', note: 'demo start' });
const clientA = `Client A ${tag}`, clientB = `Client B ${tag}`;
const jobA = await job(clientA, 1600), jobB = await job(clientB, 1600);
const pb = () => view().getByTestId('pay-breakdown');
const box = () => view().getByTestId('pay-split');

console.log('\nThe stylist (Wanjiku) checks out Client A: total KSh 1,600');
await signIn('stylist@dantesras.test');
await step('Checkout shows "My earnings" and "Salon" boxes; Complete sale is blocked while they are empty', async () => {
  await go(`/checkout?booking=${jobA}`);
  await box().waitFor();
  await box().scrollIntoViewIfNeeded();
  await pause(SLOW * 2);
  await fill(view().locator('app-payment-entry').first(), 'Amount', '1600');
  await view().locator('ion-button').filter({ hasText: 'Complete sale' }).click();
  await page.locator('ion-toast').filter({ hasText: 'Type the amounts' }).last().waitFor();
  await pause(SLOW * 2);
});
await step('She types My earnings 500 and Salon 300 → Owner shows KSh 800', async () => {
  await fill(box(), 'My earnings (KSh)', '500');
  await pause(SLOW);
  await fill(box(), 'Salon (KSh)', '300');
  await expectText(box().getByTestId('split-owner'), 'KSh 800');
  await box().scrollIntoViewIfNeeded();
  await pause(SLOW * 3);
});
await step('Complete sale → "Sale recorded"', async () => {
  await view().locator('ion-button').filter({ hasText: 'Complete sale' }).click();
  await view().getByText('Sale recorded').waitFor();
  await pause(SLOW * 2);
});
await step('My earnings: Client A KSh 500; unpaid KSh 500', async () => {
  await go('/my-earnings');
  const line = pb().getByTestId('pb-line').filter({ hasText: clientA });
  await expectText(line.getByTestId('pb-line-amount'), 'KSh 500');
  await expectText(pb().getByTestId('pb-unpaid'), 'KSh 500');
  await pause(SLOW * 3);
});

console.log('\nSecond sale: Client B, KSh 1,600 → 400 + salon 200 (owner 1,000)');
await step('She records it → My earnings adds up to KSh 900', async () => {
  await go(`/checkout?booking=${jobB}`);
  await box().waitFor();
  await fill(box(), 'My earnings (KSh)', '400');
  await fill(box(), 'Salon (KSh)', '200');
  await expectText(box().getByTestId('split-owner'), 'KSh 1,000');
  await pause(SLOW * 2);
  await fill(view().locator('app-payment-entry').first(), 'Amount', '1600');
  await view().locator('ion-button').filter({ hasText: 'Complete sale' }).click();
  await view().getByText('Sale recorded').waitFor();
  await go('/my-earnings');
  await expectText(pb().getByTestId('pb-unpaid'), 'KSh 900', 40);
  await pb().getByTestId('pb-line').filter({ hasText: clientB }).waitFor();
  await pause(SLOW * 3);
});

console.log('\nThe owner is told');
await step('Owner: notification "Pay entered at checkout" with the amounts', async () => {
  await signIn('owner@dantesras.test');
  await go('/notifications');
  const n = view().getByTestId('notifications');
  await expectText(n, 'you keep KSh 800');
  await expectText(n, 'stylist KSh 500');
  await pause(SLOW * 4);
});

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} passed`);
for (const r of bad) console.log('  ✘', r.name, '–', r.err);
process.exit(bad.length ? 1 : 0);

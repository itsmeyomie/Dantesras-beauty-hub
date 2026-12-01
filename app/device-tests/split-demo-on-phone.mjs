// =====================================================================
// DEMO on the phone (1 Dec 2026): how the payment split works after a stylist checks someone out, in the TEST copy of the app
// ("Dantesras TEST") against the computer's test database, with test logins only.
// No screenshots are taken. Slowed down so a person can watch the phone.
// WhatsApp / share / print screens are only opened and closed again (Back) – nothing is sent or printed.
//
//   adb reverse tcp:54321 tcp:54321 && node device-tests/split-demo-on-phone.mjs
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


// two services with their own amounts: [price, salon, finisher, stylist]
const cat = (await db('service_categories?select=id&name=eq.Adult%20Hair', undefined, { method: 'GET' }))[0].id;
const [svcA] = await db('services?select=id,name', { category_id: cat, name: `Knotless A${tag}`, price: 1800, salon_fee: 200, finisher_fee: 200, stylist_fee: 700 });
const [svcB] = await db('services?select=id,name', { category_id: cat, name: `Treatment B${tag}`, price: 1000, salon_fee: 100, finisher_fee: 150, stylist_fee: 400 });
const wanjiku = await staffId('Wanjiku Kamau');
const faith = await staffId('Faith Wambui');
async function job(guest) {
  const [b] = await db('bookings', { channel: 'salon', duration_min: 60, status: 'in_progress', scheduled_at: new Date().toISOString(), guest_name: guest });
  for (const [s, p] of [[svcA, 1800], [svcB, 1000]]) await db('booking_services', { booking_id: b.id, service_id: s.id, name: s.name, price: p });
  await db('booking_staff', { booking_id: b.id, staff_id: wanjiku, part: 'main' });
  await db('booking_staff', { booking_id: b.id, staff_id: faith, part: 'finisher' });
  return b.id;
}

await launch();
const start = await unpaid(wanjiku);
if (start > 0) await db('staff_payouts', { staff_id: wanjiku, kind: 'payout', amount: start, method: 'cash', note: 'demo start' });
const guest1 = `Client One ${tag}`, guest2 = `Client Two ${tag}`;
const job1 = await job(guest1), job2 = await job(guest2);
const pb = () => view().getByTestId('pay-breakdown');

console.log('\n1. The stylist (Wanjiku) checks out Client One: 2 services = KSh 2,800');
await signIn('stylist@dantesras.test');
await step('Checkout: the stylist sees the total but NO split (that is for the owner only)', async () => {
  await go(`/checkout?booking=${job1}`);
  await view().getByText('Complete sale').first().waitFor();
  if (await view().getByTestId('pay-split').count()) throw new Error('the split is visible to the stylist');
  await pause(SLOW * 2);
  await fill(view().locator('app-payment-entry').first(), 'Amount', '2800');
  await pause(SLOW);
  await view().locator('ion-button').filter({ hasText: 'Complete sale' }).click();
  await view().getByText('Sale recorded').waitFor();
  await pause(SLOW * 2);
});
await step('Her earnings: Client One → Main stylist KSh 1,100 (700 + 400); unpaid KSh 1,100', async () => {
  await go('/my-earnings');
  const line = pb().getByTestId('pb-line').filter({ hasText: guest1 });
  await expectText(line, 'Main stylist');
  await expectText(line.getByTestId('pb-line-amount'), 'KSh 1,100');
  await expectText(pb().getByTestId('pb-unpaid'), 'KSh 1,100');
  await line.scrollIntoViewIfNeeded();
  await pause(SLOW * 3);
});

console.log('\n2. The owner sees the split for Client Two before checking out');
await step('Owner checkout: salon 300, finisher 350, stylist 1,100, owner keeps 1,050', async () => {
  await signIn('owner@dantesras.test');
  await go(`/checkout?booking=${job2}`);
  const box = view().getByTestId('pay-split');
  await box.waitFor();
  await expectText(box.getByTestId('split-salon-fee'), 'KSh 300');
  await expectText(box.getByTestId('split-finisher'), 'KSh 350');
  await expectText(box.getByTestId('split-stylist'), 'KSh 1,100');
  await expectText(box.getByTestId('split-owner'), 'KSh 1,050');
  await box.scrollIntoViewIfNeeded();
  await pause(SLOW * 4);
  await fill(view().locator('app-payment-entry').first(), 'Amount', '2800');
  await view().locator('ion-button').filter({ hasText: 'Complete sale' }).click();
  await view().getByText('Sale recorded').waitFor();
  await pause(SLOW);
});

console.log('\n3. Back to the stylist: it adds up');
await step('Her earnings now: two jobs, unpaid KSh 2,200', async () => {
  await signIn('stylist@dantesras.test');
  await go('/my-earnings');
  await expectText(pb().getByTestId('pb-unpaid'), 'KSh 2,200');
  await pb().getByTestId('pb-line').filter({ hasText: guest2 }).waitFor();
  await pb().getByTestId('pb-line').filter({ hasText: guest1 }).scrollIntoViewIfNeeded();
  await pause(SLOW * 4);
});

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} passed`);
for (const r of bad) console.log('  ✘', r.name, '–', r.err);
process.exit(bad.length ? 1 : 0);

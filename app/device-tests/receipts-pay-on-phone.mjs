// =====================================================================
// Real-phone check of receipts + staff pay (29 Nov 2026), in the TEST copy of the app
// ("Dantesras TEST") against the computer's test database, with test logins only.
// No screenshots are taken. Slowed down so a person can watch the phone.
// WhatsApp / share / print screens are only opened and closed again (Back) – nothing is sent or printed.
//
//   adb reverse tcp:54321 tcp:54321 && node device-tests/receipts-pay-on-phone.mjs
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

// a service 1,800 with amounts: salon 200, finisher 200, main stylist 700
const cat = (await db('service_categories?select=id&name=eq.Adult%20Hair', undefined, { method: 'GET' }))[0].id;
const [svc] = await db('services?select=id,name', { category_id: cat, name: `Knotless P${tag}`, price: 1800, salon_fee: 200, finisher_fee: 200, stylist_fee: 700 });
const wanjiku = await staffId('Wanjiku Kamau');
const faith = await staffId('Faith Wambui');
async function job(guest) {
  const [b] = await db('bookings', { channel: 'salon', duration_min: 60, status: 'in_progress', scheduled_at: new Date().toISOString(), guest_name: guest });
  await db('booking_services', { booking_id: b.id, service_id: svc.id, name: svc.name, price: 1800 });
  await db('booking_staff', { booking_id: b.id, staff_id: wanjiku, part: 'main' });
  await db('booking_staff', { booking_id: b.id, staff_id: faith, part: 'finisher' });
  return b.id;
}
/** the computer (front desk) checks out a job while the phone is on another screen */
async function checkoutFromComputer(bookingId, guest) {
  return db('rpc/checkout', { p: {
    booking_id: bookingId, client_id: null, guest_name: guest, channel: 'salon', discount: 0, discount_reason: null, owner_approved: false, transport_fee: 0,
    items: [{ kind: 'service', service_id: svc.id, variant_id: null, product_id: null, name: svc.name, qty: 1, unit_price: 1800 }],
    staff: [{ staff_id: wanjiku, share_pct: 50, part: 'main' }, { staff_id: faith, share_pct: 50, part: 'finisher' }],
    pay: null, payments: [{ method: 'cash', amount: 1800, mpesa_ref: null, mpesa_at: null }],
  } });
}

await launch();
// start from a clean slate for Wanjiku so the numbers are easy to follow
const start = await unpaid(wanjiku);
if (start > 0) await db('staff_payouts', { staff_id: wanjiku, kind: 'payout', amount: start, method: 'cash', note: 'phone test start' });

// ================= OWNER: checkout → receipt =================
console.log('\nOwner (test login): checkout and receipt');
await signIn('owner@dantesras.test');
const guestA = `Client A ${tag}`;
const bookingA = await job(guestA);
await step('checkout on the phone, then "Receipt"', async () => {
  await go(`/checkout?booking=${bookingA}`);
  await fill(view().locator('app-payment-entry').first(), 'Amount', '1800');
  await pause(600);
  await view().locator('ion-button').filter({ hasText: 'Complete sale' }).click();
  await view().getByText('Sale recorded').waitFor();
  await pause();
  await view().getByTestId('co-receipt').click();
  await page.getByTestId('receipt').waitFor();
  await expectText(page.getByTestId('receipt-client'), guestA);
  await expectText(page.getByTestId('receipt-total'), 'KSh 1,800');
  await expectText(page.getByTestId('receipt-served'), 'Wanjiku Kamau, Faith Wambui (finisher)');
  if (/commission|salon fee/i.test(await page.getByTestId('receipt').textContent())) throw new Error('pay details on the receipt');
  console.log('     ', (await page.getByTestId('receipt-no').textContent()).trim());
  await pause(SLOW * 2);
});
await step('PDF → the phone\'s save / send screen opens', () =>
  opensOutside(() => page.getByTestId('receipt-pdf').click(), /^(android|com\.android\.intentresolver|com\.oplus|com\.coloros)/));
await step('WhatsApp → WhatsApp opens with the receipt (closed without sending)', () =>
  opensOutside(() => page.getByTestId('receipt-whatsapp').click(), /^(com\.whatsapp|com\.whatsapp\.w4b|android|com\.android\.intentresolver)/));
await step('Print → the phone\'s printing screen opens', () =>
  opensOutside(() => page.getByTestId('receipt-print').click(), /printspooler|print/i));

// ================= RECEPTIONIST: Receipts =================
console.log('\nReceptionist (test login): find a receipt');
await step('Receipts: search the client, open her receipt', async () => {
  await signIn('reception@dantesras.test');
  await go('/receipts');
  await page.locator('[data-testid="receipt-search"] input').fill(guestA);
  await pause();
  const row = view().getByTestId('receipt-row').filter({ hasText: guestA });
  await row.waitFor();
  await row.click();
  await expectText(page.getByTestId('receipt-client'), guestA);
  await page.getByTestId('receipt-print').waitFor();
  await pause(SLOW * 2);
  await page.getByTestId('receipt-close').click();
});

// ================= STYLIST: pay in real time =================
console.log('\nStylist Wanjiku (test login): her pay, live');
await signIn('stylist@dantesras.test');
const pb = () => view().getByTestId('pay-breakdown');
await step('My earnings: Client A job, main stylist, KSh 700, unpaid KSh 700', async () => {
  await go('/my-earnings');
  const line = pb().getByTestId('pb-line').filter({ hasText: guestA });
  await expectText(line, 'Main stylist');
  await expectText(line.getByTestId('pb-line-amount'), 'KSh 700');
  await expectText(pb().getByTestId('pb-unpaid'), 'KSh 700');
  await line.scrollIntoViewIfNeeded();
  await pause(SLOW * 2);
});
const guestB = `Client B ${tag}`;
await step('LIVE: front desk checks out Client B on the computer → her screen adds KSh 700 by itself', async () => {
  await checkoutFromComputer(await job(guestB), guestB);
  console.log('     (computer recorded the sale – watch the phone)');
  await expectText(pb().getByTestId('pb-unpaid'), 'KSh 1,400', 40);
  await pb().getByTestId('pb-line').filter({ hasText: guestB }).waitFor();
  await pause(SLOW * 2);
});
await step('LIVE: owner pays her KSh 1,000 → her unpaid drops to KSh 400 by itself', async () => {
  await db('staff_payouts', { staff_id: wanjiku, kind: 'payout', amount: 1000, method: 'mpesa_send' });
  console.log('     (owner paid KSh 1,000 – watch the phone)');
  await expectText(pb().getByTestId('pb-unpaid'), 'KSh 400', 40);
  await expectText(pb().getByTestId('pb-line').filter({ hasText: guestB }), 'Part paid');
  await pause(SLOW * 2);
});
await step('LIVE: owner pays the last KSh 400 → her unpaid is KSh 0', async () => {
  await db('staff_payouts', { staff_id: wanjiku, kind: 'payout', amount: 400, method: 'cash' });
  await expectText(pb().getByTestId('pb-unpaid'), 'KSh 0', 40);
  await pb().getByTestId('pb-tab-payments').click();
  await pause();
  const p = pb().getByTestId('pb-payment').first();
  await p.locator('button').first().click();
  await expectText(p.getByTestId('pb-covered'), guestB);
  await pause(SLOW * 2);
});

// ================= OWNER: change a job =================
console.log('\nOwner: change what someone gets');
await step('Team → Wanjiku → change Client A from KSh 700 to KSh 900 (reason)', async () => {
  await signIn('owner@dantesras.test');
  await go('/staff-list');
  await view().getByTestId('team-row').filter({ hasText: 'Wanjiku Kamau' }).click();
  const o = modal().getByTestId('pay-breakdown');
  await expectText(o.getByTestId('pb-unpaid'), 'KSh 0');
  await o.getByTestId('pb-tab-all').click();
  const line = o.getByTestId('pb-line').filter({ hasText: guestA });
  await line.scrollIntoViewIfNeeded();
  await pause();
  await line.getByTestId('pb-change').click();
  await line.getByTestId('pb-edit-amount').fill('900');
  await line.getByTestId('pb-edit-reason').fill('Extra long hair');
  await pause();
  await line.getByTestId('pb-edit-save').click();
  await expectText(line.getByTestId('pb-line-amount'), 'KSh 900');
  await expectText(o.getByTestId('pb-unpaid'), 'KSh 200'); // already paid → +200 on the next pay
  await pause(SLOW * 2);
});
await step('the stylist sees the change and the reason', async () => {
  await signIn('stylist@dantesras.test');
  await go('/my-earnings');
  await expectText(pb().getByTestId('pb-unpaid'), 'KSh 200');
  await pb().getByTestId('pb-tab-all').click();
  const line = pb().getByTestId('pb-line').filter({ hasText: guestA });
  await expectText(line, 'Extra long hair');
  if (await pb().getByTestId('pb-change').count()) throw new Error('stylist can change amounts');
  await line.scrollIntoViewIfNeeded();
  await pause(SLOW * 2);
});

// ================= EXPORTS =================
console.log('\nOwner: every PDF / Excel / print button');
await signIn('owner@dantesras.test');
await step('Reports → "Print / PDF" opens the printing screen', async () => {
  await go('/reports');
  await pause();
  await opensOutside(() => view().locator('ion-button').filter({ hasText: 'Print / PDF' }).click(), /printspooler|print/i);
});
for (const [name, id] of [['PDF', 'export-pdf'], ['Excel', 'export-excel']]) {
  await step(`Expenses → Reports → ${name} opens the save / send screen`, async () => {
    await go('/expenses');
    await view().locator('ion-segment-button').filter({ hasText: 'Reports' }).click();
    await pause();
    await opensOutside(() => view().getByTestId(id).click(), /^(android|com\.android\.intentresolver|com\.oplus|com\.coloros)/);
  });
}

const ok = results.filter((r) => r.ok).length;
console.log(`\n${ok}/${results.length} passed on the phone`);
for (const r of results.filter((x) => !x.ok)) console.log('  FAILED:', r.name, '–', r.err);
process.exit(ok === results.length ? 0 : 1);

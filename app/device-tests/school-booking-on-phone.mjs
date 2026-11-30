// =====================================================================
// Real-phone check of school bookings (30 Nov 2026), in the TEST copy of the app ("Dantesras TEST")
// against the computer's test database, with test logins and a made-up client only.
// No screenshots are taken. Slowed down so a person can watch the phone.
//
//   1. a client books 3 courses and pays the booking fees (simulated M-Pesa) → "Booked successfully"
//   2. the owner accepts: 10% off Nails, KSh 2,000 off Make-up, teacher Wanjiku for Hairdressing
//   3. the client sees discounts, teacher, balances; the school records a payment on the computer
//      → the client's balance drops by itself on the phone
//   4. Wanjiku (stylist) sees her new student
//
//   adb reverse tcp:54321 tcp:54321 && node device-tests/school-booking-on-phone.mjs
// =====================================================================
import { _android } from 'playwright';

const PKG = 'ke.dantesras.app.test';
const BASE = 'http://localhost';
const API = 'http://localhost:54321/rest/v1';
const PW = 'test1234';
const SLOW = Number(process.env.SLOW ?? 1500);
const results = [];
const tag = Date.now().toString(36).slice(-5);
const STUDENT = `Phone Student ${tag}`;
const EMAIL = `school.${tag}@example.com`;
const PHONE = '0711' + String(Date.now() % 1_000_000).padStart(6, '0');

const [device] = await _android.devices();
if (!device) throw new Error('No phone found (adb devices)');
console.log('Phone:', device.model(), '· client', STUDENT);

// ----- test database (as the owner test login) -----
let ownerToken;
async function db(path, body, method = 'POST') {
  ownerToken ??= (await (await fetch(`${API}/rpc/staff_login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_email: 'owner@dantesras.test', p_password: PW }) })).json()).token;
  const r = await fetch(`${API}/${path}`, { method, headers: { 'Content-Type': 'application/json', 'x-staff-token': ownerToken, Prefer: 'return=representation' }, body: body && JSON.stringify(body) });
  const t = await r.text();
  if (!r.ok) throw new Error(`${path}: ${t}`);
  return t ? JSON.parse(t) : null;
}

// ----- phone helpers -----
let page;
async function launch() {
  await device.shell(`am force-stop ${PKG}`);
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
async function choose(scope, label, option) {
  await scope.locator('ion-select').filter({ hasText: label }).first().click();
  const overlay = page.locator('ion-action-sheet, ion-popover, ion-alert, ion-select-modal').filter({ visible: true }).last();
  await overlay.waitFor();
  await pause(600);
  await overlay.locator('button, ion-item, ion-radio').filter({ hasText: option }).first().click();
  await overlay.waitFor({ state: 'hidden' });
}
async function expectText(loc, text, tries = 40) {
  for (let i = 0; i < tries; i++) {
    if ((await loc.count()) && ((await loc.first().textContent()) ?? '').includes(text)) return;
    await page.waitForTimeout(500);
  }
  throw new Error(`expected "${text}", found "${(await loc.count()) ? (await loc.first().textContent())?.trim() : 'nothing'}"`);
}
async function staffSignIn(email) {
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.goto(`${BASE}/staff/sign-in`);
  await view().getByTestId('su-email').fill(email);
  await view().getByTestId('su-password').fill(PW);
  await view().getByTestId('su-submit').click();
  await page.waitForFunction(() => !location.pathname.includes('sign-in'), null, { timeout: 20_000 });
  await pause();
}
async function clientSignIn(first) {
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.goto(`${BASE}/portal/sign-in`);
  await view().getByTestId('signin-address').fill(EMAIL);
  await view().getByTestId('signin-send').click();
  const code = ((await view().getByTestId('dev-code').locator('strong').textContent()) ?? '').trim();
  await pause(800);
  await view().getByTestId('signin-code').fill(code);
  if (first) {
    await view().getByTestId('signin-name').fill(STUDENT);
    await view().getByTestId('signin-phone').fill(PHONE);
    await pause(800);
    await view().getByTestId('signin-save-name').click();
  }
  await page.locator('ion-toast').filter({ hasText: 'Welcome' }).last().waitFor();
  await pause();
}
const go = async (url) => { await page.goto(`${BASE}${url}`); await pause(900); };

await launch();
let bookingNo = '';

// ================= CLIENT: book 3 courses =================
console.log('\nClient (made-up, signs in with an email code): book the school');
await step('sign in and open School: booking fees 8,000 / 8,000 / 10,300', async () => {
  await clientSignIn(true);
  await go('/portal/school');
  await expectText(view().locator('[data-course="Hairdressing"]').getByTestId('course-booking-fee'), 'KSh 8,000');
  await expectText(view().locator('[data-course="Nail technology"]').getByTestId('course-booking-fee'), 'KSh 8,000');
  await expectText(view().locator('[data-course="Make-up"]').getByTestId('course-booking-fee'), 'KSh 10,300');
});
await step('add 3 courses → bar shows 3 courses · KSh 26,300', async () => {
  for (const c of ['Hairdressing', 'Nail technology', 'Make-up']) {
    const card = view().locator(`[data-course="${c}"]`);
    await card.scrollIntoViewIfNeeded();
    await pause(700);
    await card.getByTestId('course-pick').click();
    await pause(700);
  }
  await expectText(view().getByTestId('book-bar'), '3 courses · KSh 26,300');
  await pause();
});
await step('fill the booking, tick "non-refundable", pay KSh 26,300 by (test) M-Pesa', async () => {
  await view().getByTestId('book-open').click();
  const m = modal();
  await expectText(m.getByTestId('book-to-pay'), 'KSh 26,300');
  await pause();
  await m.getByTestId('book-guardian').fill('Mary Mother');
  await m.getByTestId('book-guardian-phone').fill('0722 999 888');
  await m.getByTestId('book-agree').check();
  await pause();
  await m.getByTestId('book-send').click();
  await m.getByText('Pay the booking fee').waitFor();
  await pause();
  const stk = page.locator('app-stk-push').filter({ visible: true }).last();
  await stk.getByTestId('stk-send').click();
  const sim = stk.getByTestId('sim-phone');
  await sim.waitFor();
  await pause();
  await sim.getByLabel('M-Pesa PIN').fill('4321');
  await pause(800);
  await sim.getByRole('button', { name: 'Send' }).click();
  await stk.getByText(/received/).waitFor({ timeout: 20_000 });
  await pause();
  await m.locator('ion-button').filter({ hasText: 'Done' }).click();
});
await step('"Booked successfully" with the booking number', async () => {
  const m = modal();
  await expectText(m.getByTestId('book-done'), 'Booked successfully');
  bookingNo = ((await m.getByTestId('book-no').textContent()) ?? '').trim();
  console.log('     ', bookingNo);
  await pause(SLOW * 2);
  await m.getByRole('button', { name: 'Done' }).click();
  const card = view().locator(`[data-testid="school-booking"][data-no="${bookingNo}"]`);
  await expectText(card.getByTestId('book-status'), 'Booked – place held');
  await card.scrollIntoViewIfNeeded();
  await pause(SLOW * 2);
});

// ================= OWNER: accept with discounts and a teacher =================
console.log('\nOwner (test login): accept the booking');
await step('School → Bookings: the booking is there, fee paid', async () => {
  await staffSignIn('owner@dantesras.test');
  await go('/school?tab=bookings');
  const sb = view().locator(`[data-testid="sb-card"][data-no="${bookingNo}"]`);
  await expectText(sb.getByTestId('sb-status'), 'Fee paid – place held');
  await expectText(sb.getByTestId('sb-paid'), 'KSh 26,300 of KSh 26,300');
  await sb.scrollIntoViewIfNeeded();
  await pause(SLOW * 2);
  await sb.getByTestId('sb-accept').click();
});
await step('Accept: Wanjiku teaches Hairdressing, 10% off Nails, KSh 2,000 off Make-up', async () => {
  const a = modal();
  const hair = a.locator('[data-testid="sb-item"][data-course="Hairdressing"]');
  const nails = a.locator('[data-testid="sb-item"][data-course="Nail technology"]');
  const makeup = a.locator('[data-testid="sb-item"][data-course="Make-up"]');
  await choose(hair, 'Teacher', 'Wanjiku Kamau');
  await pause();
  await nails.scrollIntoViewIfNeeded();
  await fill(nails, 'Discount', '10');
  await choose(nails, 'Discount in', '% of the course fee');
  await expectText(nails.getByTestId('sb-balance'), 'KSh 10,000');
  await pause();
  await makeup.scrollIntoViewIfNeeded();
  await fill(makeup, 'Discount', '2000');
  await expectText(makeup.getByTestId('sb-balance'), 'KSh 5,700');
  await pause(SLOW * 2);
  await a.getByTestId('sb-accept-save').click();
  await page.locator('ion-toast').filter({ hasText: 'enrolled' }).last().waitFor();
  await pause();
});
await step('Students list: 3 courses for the student, Wanjiku as teacher', async () => {
  await view().locator('ion-segment-button').filter({ hasText: 'Students' }).click();
  const rows = view().getByTestId('student-row').filter({ hasText: STUDENT });
  await rows.first().waitFor();
  if ((await rows.count()) !== 3) throw new Error(`expected 3 rows, found ${await rows.count()}`);
  await expectText(rows.filter({ hasText: 'Hairdressing' }), 'Teacher: Wanjiku Kamau');
  await rows.first().scrollIntoViewIfNeeded();
  await pause(SLOW * 2);
});

// ================= CLIENT: balances, live update =================
console.log('\nClient again: what the student sees');
const enrol = (c) => view().getByTestId('enrolment').filter({ hasText: c });
await step('My studies: discounts, teacher, balances 16,000 / 10,000 / 5,700', async () => {
  await clientSignIn(false);
  await go('/portal/school');
  await expectText(enrol('Hairdressing').getByTestId('balance'), 'KSh 16,000');
  await expectText(enrol('Hairdressing').getByTestId('enrol-teacher'), 'Wanjiku Kamau');
  await expectText(enrol('Nail technology').getByTestId('balance'), 'KSh 10,000');
  await expectText(enrol('Nail technology').getByTestId('enrol-discount'), 'KSh 2,000');
  await expectText(enrol('Make-up').getByTestId('balance'), 'KSh 5,700');
  await enrol('Hairdressing').scrollIntoViewIfNeeded();
  await pause(SLOW * 2);
});
await step('LIVE: the school records KSh 5,000 cash on the computer → Hairdressing balance drops to KSh 11,000 by itself', async () => {
  const [st] = await db(`v_student_balances?select=id&name=eq.${encodeURIComponent(STUDENT)}&course_name=eq.Hairdressing`, undefined, 'GET');
  await db('payments', { kind: 'school_fee', student_id: st.id, method: 'cash', amount: 5000 });
  console.log('     (computer recorded KSh 5,000 – watch the phone)');
  await expectText(enrol('Hairdressing').getByTestId('balance'), 'KSh 11,000', 50);
  await pause(SLOW * 2);
});

// ================= TEACHER =================
console.log('\nStylist Wanjiku (test login): her students');
await step('Today shows "My students"; the list has the new student', async () => {
  await staffSignIn('stylist@dantesras.test');
  await go('/my-day');
  const link = view().getByTestId('my-students-link');
  await link.waitFor();
  await link.scrollIntoViewIfNeeded();
  await pause(SLOW * 2);
  await link.click();
  await expectText(view().getByTestId('my-student').filter({ hasText: STUDENT }), 'Hairdressing');
  await pause(SLOW * 2);
});

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} passed`);
for (const r of bad) console.log('  ✘', r.name, '–', r.err);
process.exit(bad.length ? 1 : 0);

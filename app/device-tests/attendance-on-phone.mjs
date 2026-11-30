// =====================================================================
// Real-phone check of school progress + attendance (30 Nov 2026), in the TEST copy of the app
// ("Dantesras TEST") against the computer's test database, with test logins and a made-up client only.
// No screenshots are taken. Slowed down so a person can watch the phone.
// The test database's school clock is moved to 10:00 / 19:30 on a school day, then put back.
//
//   1. the student sees "Expected to start" for a future course and "In progress" for a running one
//   2. presses "I'm present today" → marked present; teacher + owner alerted
//   3. the teacher corrects an absent day (excused, with a reason); the owner sees it
//   4. after 7 pm the button is closed; the 19:00 job marks the rest absent
//
//   adb reverse tcp:54321 tcp:54321 && node device-tests/attendance-on-phone.mjs
// =====================================================================
import { _android } from 'playwright';

const PKG = 'ke.dantesras.app.test';
const BASE = 'http://localhost';
const SQL = 'http://localhost:54321/console/sql';
const PW = 'test1234';
const SLOW = Number(process.env.SLOW ?? 1500);
const results = [];
const tag = Date.now().toString(36).slice(-5);
const STUDENT = `Phone Pupil ${tag}`;
const EMAIL = `pupil.${tag}@example.com`;
const PHONE = '0711' + String(Date.now() % 1_000_000).padStart(6, '0');

const [device] = await _android.devices();
if (!device) throw new Error('No phone found (adb devices)');
console.log('Phone:', device.model(), '· client', STUDENT);

async function sql(q) {
  const r = await (await fetch(SQL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sql: q }) })).json();
  if (r.error) throw new Error(r.error);
  return r.rows;
}
async function clock(time) {
  await sql(`insert into school_clock(id, shift)
    select 1, (d + time '${time}') - (now() at time zone 'Africa/Nairobi')
      from (select (now() at time zone 'Africa/Nairobi')::date
                 + case when extract(isodow from now() at time zone 'Africa/Nairobi') = 7 then 1 else 0 end as d) x
    on conflict (id) do update set shift = excluded.shift`);
}
async function addStudent(course, offset) {
  await sql(`insert into students(name, phone, course_id, start_date, total_fee, client_id, teacher_id, created_at)
    select '${STUDENT}', '${PHONE}', c.id, school_today() + ${offset}, course_total(c.id),
           (select id from clients where name = '${STUDENT}' order by created_at desc limit 1),
           (select id from staff where email = 'stylist@dantesras.test'), now() - interval '60 days'
      from courses c where c.name = '${course}'`);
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
const pause = (ms = SLOW) => page.waitForTimeout(ms);
async function step(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log('  ✔', name); }
  catch (e) { results.push({ name, ok: false, err: String(e.message ?? e).split('\n')[0] }); console.log('  ✘', name, '–', String(e.message ?? e).split('\n')[0]); }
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
const enrol = (c) => view().getByTestId('enrolment').filter({ hasText: c });

try {
  await launch();
  await clock('10:00');

  console.log('\nStudent (made-up client): progress and Present');
  await step('sign in; the school enrols them in Hairdressing (starts in 30 days) and Nails (started 9 days ago)', async () => {
    await clientSignIn(true);
    await addStudent('Hairdressing', 30);
    await addStudent('Nail technology', -9);
    await go('/portal/school');
    await enrol('Hairdressing').waitFor();
  });
  await step('Hairdressing: "Expected to start" with the finish date, no Present button', async () => {
    const c = enrol('Hairdressing');
    await c.scrollIntoViewIfNeeded();
    await expectText(c.getByTestId('cp-phase'), 'Expected to start');
    await expectText(c.getByTestId('course-progress'), 'Expected to finish');
    if (await c.getByTestId('present-btn').count()) throw new Error('Present button shown before the start');
    await pause(SLOW * 2);
  });
  await step('Nails: "In progress", week 2 of 10, expected finish date', async () => {
    const c = enrol('Nail technology');
    await c.scrollIntoViewIfNeeded();
    await expectText(c.getByTestId('cp-phase'), 'In progress');
    await expectText(c.getByTestId('course-progress'), 'Week 2 of 10');
    await expectText(c.getByTestId('course-progress'), 'expected to finish');
    await pause(SLOW * 2);
  });
  await step('press "I\'m present today" → marked present, Present 1', async () => {
    const c = enrol('Nail technology');
    await c.getByTestId('present-btn').scrollIntoViewIfNeeded();
    await pause();
    await c.getByTestId('present-btn').click();
    await page.locator('ion-toast').filter({ hasText: 'Marked present' }).last().waitFor();
    await expectText(c.getByTestId('present-done'), 'You are marked present today');
    await expectText(c.getByTestId('cp-att'), 'Present 1');
    await pause(SLOW * 2);
  });
  await step('teacher and owner got the "Present" alert', async () => {
    const rows = await sql(`select st.email from notifications n join staff st on st.id = n.staff_id where n.title = 'Present: ${STUDENT}'`);
    const emails = rows.map((r) => r.email);
    if (!emails.includes('stylist@dantesras.test') || !emails.includes('owner@dantesras.test')) throw new Error('alerts: ' + emails.join(', '));
  });
  await step('See attendance: today Present, earlier days Absent', async () => {
    const c = enrol('Nail technology');
    await c.getByTestId('att-toggle').click();
    await expectText(c.getByTestId('att-day').first().getByTestId('att-status'), 'Present');
    await expectText(c.getByTestId('att-day').nth(1).getByTestId('att-status'), 'Absent');
    await c.getByTestId('attendance-list').scrollIntoViewIfNeeded();
    await pause(SLOW * 2);
  });

  console.log('\nStylist Wanjiku (test login): My students');
  let fixedDay = '';
  await step('My students: Nails in progress, Hairdressing expected to start', async () => {
    await staffSignIn('stylist@dantesras.test');
    await go('/my-students');
    const mine = view().getByTestId('my-student').filter({ hasText: STUDENT });
    await expectText(mine.filter({ hasText: 'Nail technology' }).getByTestId('cp-phase'), 'In progress');
    await expectText(mine.filter({ hasText: 'Hairdressing' }).getByTestId('cp-phase'), 'Expected to start');
    await mine.filter({ hasText: 'Nail technology' }).scrollIntoViewIfNeeded();
    await pause(SLOW * 2);
  });
  await step('correct an absent day → Excused, "Sick – called the school"', async () => {
    const card = view().getByTestId('my-student').filter({ hasText: STUDENT }).filter({ hasText: 'Nail technology' });
    await card.getByTestId('att-toggle').click();
    const day = card.getByTestId('att-day').nth(1);
    await day.waitFor();
    fixedDay = (await day.getAttribute('data-day')) ?? '';
    await day.scrollIntoViewIfNeeded();
    await pause();
    await day.getByTestId('att-fix').click();
    await pause(800);
    await day.getByTestId('att-opt-excused').check();
    await day.getByTestId('att-reason').fill('Sick – called the school');
    await pause();
    await day.getByTestId('att-save').click();
    await page.locator('ion-toast').filter({ hasText: 'Attendance updated' }).last().waitFor();
    await expectText(card.locator(`[data-testid="att-day"][data-day="${fixedDay}"]`).getByTestId('att-status'), 'Excused');
    await pause(SLOW * 2);
  });

  console.log('\nOwner (test login): School');
  await step('Students list shows the progress; the student\'s attendance shows the excused day', async () => {
    await staffSignIn('owner@dantesras.test');
    await go('/school');
    await view().locator('ion-searchbar input').fill(STUDENT);
    const row = view().getByTestId('student-row').filter({ hasText: 'Nail technology' });
    await expectText(row.getByTestId('cp-phase'), 'In progress');
    await pause(SLOW * 2);
    await row.click();
    const sheet = page.locator('ion-modal').filter({ hasText: 'Attendance' }).last();
    const d = sheet.locator(`[data-testid="att-day"][data-day="${fixedDay}"]`);
    await d.scrollIntoViewIfNeeded();
    await expectText(d, 'Sick – called the school');
    await pause(SLOW * 2);
    await sheet.getByRole('button', { name: 'Close' }).click();
  });

  console.log('\nAfter 7 pm');
  await step('a new Make-up course (started 3 days ago): at 19:30 the button is closed', async () => {
    await addStudent('Make-up', -3);
    await clock('19:30');
    await clientSignIn(false);
    await go('/portal/school');
    const c = enrol('Make-up');
    await c.scrollIntoViewIfNeeded();
    await expectText(c.getByTestId('present-closed'), 'Present closes at 7 pm');
    if (await c.getByTestId('present-btn').count()) throw new Error('Present button still shown after 7 pm');
    await pause(SLOW * 2);
  });
  await step('the 19:00 job marks Make-up absent today and alerts teacher + owner; Nails stays present', async () => {
    await sql(`select school_absent_job()`);
    const rows = await sql(`select st.email from notifications n join staff st on st.id = n.staff_id where n.title = 'Absent: ${STUDENT}'`);
    if (rows.length < 2) throw new Error('absent alerts: ' + rows.length);
    await go('/portal/school');
    await expectText(enrol('Make-up').getByTestId('cp-today'), 'Today: absent');
    await expectText(enrol('Nail technology').getByTestId('cp-today'), 'Today: present');
    await enrol('Make-up').scrollIntoViewIfNeeded();
    await pause(SLOW * 2);
  });
} finally {
  await sql('delete from school_clock').catch(() => undefined);
}

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} passed`);
for (const r of bad) console.log('  ✘', r.name, '–', r.err);
process.exit(bad.length ? 1 : 0);

// =====================================================================
// Real-phone check of School → Attendance (30 Nov 2026), in the TEST copy of the app ("Dantesras TEST")
// against the computer's test database, with the owner test login and made-up students only.
// No screenshots are taken. Slowed down so a person can watch the phone.
// The test database's school clock is moved to 10:00 on a school day, then put back.
//
//   adb reverse tcp:54321 tcp:54321 && node device-tests/attendance-module-on-phone.mjs
// =====================================================================
import { _android } from 'playwright';

const PKG = 'ke.dantesras.app.test';
const BASE = 'http://localhost';
const SQL = 'http://localhost:54321/console/sql';
const PW = 'test1234';
const SLOW = Number(process.env.SLOW ?? 1500);
const results = [];
const tag = Date.now().toString(36).slice(-4);
const CAME = `Came ${tag}`, SICK = `Sick ${tag}`, AWAY = `Away ${tag}`, LEAVER = `Leaver ${tag}`, SOON = `Soon ${tag}`;

const [device] = await _android.devices();
if (!device) throw new Error('No phone found (adb devices)');
console.log('Phone:', device.model(), '· students tagged', tag);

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
async function addStudent(name, offset) {
  const [r] = await sql(`insert into students(name, phone, course_id, start_date, total_fee, teacher_id, created_at)
    select '${name}', '0711000333', c.id, school_today() + ${offset}, 24000,
           (select id from staff where email = 'stylist@dantesras.test'), now() - interval '60 days'
      from courses c where c.name = 'Hairdressing' returning id`);
  return r.id;
}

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

try {
  await clock('10:00');
  const came = await addStudent(CAME, -5);
  const sick = await addStudent(SICK, -5);
  const away = await addStudent(AWAY, -14);
  await addStudent(LEAVER, -10);
  await addStudent(SOON, 20);
  await sql(`insert into school_attendance(student_id, day, status) values ('${came}', school_today(), 'present')`);
  await launch();

  console.log('\nOwner (test login): School → Attendance');
  await step('Day: counts, ' + CAME + ' Present, ' + SICK + ' Not yet', async () => {
    await staffSignIn('owner@dantesras.test');
    await page.goto(`${BASE}/school?tab=attendance`);
    await view().getByTestId('att-module').waitFor();
    await expectText(view().locator(`[data-testid="att-row"][data-id="${came}"]`).getByTestId('att-row-status'), 'Present');
    await expectText(view().locator(`[data-testid="att-row"][data-id="${sick}"]`).getByTestId('att-row-status'), 'Not yet');
    await pause(SLOW * 2);
  });
  await step('Change ' + SICK + ' to Excused – "Hospital visit"', async () => {
    const r = view().locator(`[data-testid="att-row"][data-id="${sick}"]`);
    await r.scrollIntoViewIfNeeded();
    await pause();
    await r.getByTestId('att-row-fix').click();
    await pause(800);
    await r.getByTestId('att-row-opt-excused').check();
    await r.getByTestId('att-row-reason').fill('Hospital visit');
    await pause();
    await r.getByTestId('att-row-save').click();
    await page.locator('ion-toast').filter({ hasText: 'Attendance updated' }).last().waitFor();
    await expectText(view().locator(`[data-testid="att-row"][data-id="${sick}"]`).getByTestId('att-row-status'), 'Excused');
    await pause(SLOW * 2);
  });
  await step('Summary (whole course): ' + AWAY + ' is red – absent days in a row', async () => {
    await view().getByTestId('att-view-summary').click();
    await view().getByTestId('att-period').selectOption('course');
    const r = view().locator(`[data-testid="att-sum-row"][data-id="${away}"]`);
    await r.waitFor();
    if (!/red/.test((await r.getAttribute('class')) ?? '')) throw new Error('not red');
    await expectText(r.getByTestId('att-why'), 'days in a row');
    await r.scrollIntoViewIfNeeded();
    await pause(SLOW * 2);
    await view().getByTestId('att-only-red').check();
    await pause(SLOW * 2);
    await view().getByTestId('att-only-red').uncheck();
  });
  await step(LEAVER + ': Dropped out needs a reason → "Moved to Nakuru"', async () => {
    await view().locator('ion-segment-button').filter({ hasText: 'Students' }).first().click();
    await view().locator('ion-searchbar input').fill(LEAVER);
    await pause();
    await view().getByTestId('student-row').filter({ hasText: LEAVER }).click();
    await pause();
    await page.locator('ion-modal').last().getByRole('button', { name: 'Edit' }).click();
    const f = page.locator('ion-modal').filter({ hasText: 'Edit student' }).last();
    await f.locator('ion-select').filter({ hasText: 'Status' }).click();
    await page.locator('ion-popover').last().getByText('Dropped out').click();
    await pause();
    await f.getByRole('button', { name: 'Save' }).click();
    await page.locator('ion-toast').filter({ hasText: 'reason they dropped out' }).last().waitFor();
    await f.getByTestId('student-end-reason').locator('input').fill('Moved to Nakuru');
    await pause();
    await f.getByRole('button', { name: 'Save' }).click();
    await page.locator('ion-toast').filter({ hasText: 'Student saved' }).last().waitFor();
    await pause();
  });
  await step('Attendance → Students: Leaver under Dropped out (date + reason), Soon under Expected to start', async () => {
    await view().getByTestId('tab-attendance').click();
    await view().getByTestId('att-view-lists').click();
    const l = view().getByTestId('att-list-row').filter({ hasText: LEAVER });
    await l.waitFor();
    if ((await l.getAttribute('data-group')) !== 'dropped') throw new Error('not in Dropped out');
    await expectText(l.getByTestId('att-dropped-why'), 'Moved to Nakuru');
    const s = view().getByTestId('att-list-row').filter({ hasText: SOON });
    if ((await s.getAttribute('data-group')) !== 'upcoming') throw new Error('Soon not in Expected to start');
    await s.scrollIntoViewIfNeeded();
    await pause(SLOW);
    await l.scrollIntoViewIfNeeded();
    await pause(SLOW * 2);
  });
} finally {
  await sql('delete from school_clock').catch(() => undefined);
}

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} passed`);
for (const r of bad) console.log('  ✘', r.name, '–', r.err);
process.exit(bad.length ? 1 : 0);

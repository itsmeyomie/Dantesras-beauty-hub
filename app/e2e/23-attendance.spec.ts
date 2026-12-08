import { APIRequestContext, expect, Page, test } from '@playwright/test';
import { loginAs, toast, view, watchErrors } from './helpers';
import { newPhone, signIn } from './portal-helpers';

// School progress + attendance: "Expected to start" for a future start date; in progress with the
// week and the expected finish date; the student presses "I'm present today" (any time before 19:00,
// Monday–Friday) and the teacher + owner are told; at 19:00 the rest are marked absent;
// the owner or the teacher corrects a day with a reason.

const SQL = 'http://localhost:54329/console/sql';
async function sql<T = Record<string, unknown>>(request: APIRequestContext, q: string): Promise<T[]> {
  const r = await request.post(SQL, { data: { sql: q } });
  const body = await r.json();
  if (body.error) throw new Error(body.error);
  return body.rows as T[];
}

/** move the school clock to a Monday–Friday at the given Kenya time (today, or the next Monday on a weekend) */
async function clock(request: APIRequestContext, time: string) {
  await sql(request, `
    insert into school_clock(id, shift)
    select 1, (d + time '${time}') - (now() at time zone 'Africa/Nairobi')
      from (select (now() at time zone 'Africa/Nairobi')::date
                 + case extract(isodow from now() at time zone 'Africa/Nairobi') when 6 then 2 when 7 then 1 else 0 end as d) x
    on conflict (id) do update set shift = excluded.shift`);
}

/** a signed-in client with a Hairdressing student (teacher: the test stylist) starting `offset` school-clock days from today */
async function student(page: Page, request: APIRequestContext, offset: number) {
  const name = `Pupil ${Date.now() % 1_000_000}`;
  await signIn(page, newPhone(), name);
  const [row] = await sql<{ id: string }>(request, `
    insert into students(name, phone, course_id, start_date, total_fee, client_id, teacher_id, created_at)
    select '${name}', '0711000111', c.id, school_today() + ${offset}, 24000,
           (select id from clients where name = '${name}' order by created_at desc limit 1),
           (select id from staff where email = 'stylist@dantesras.test'),
           now() - interval '60 days'
      from courses c where c.name = 'Hairdressing' returning id`);
  return { name, id: row.id };
}

test.afterEach(async ({ request }) => {
  await sql(request, `delete from school_clock`);
});

test('future start: "Expected to start" with the finish date, no Present button', async ({ page, request }) => {
  const errors = watchErrors(page);
  await clock(request, '10:00');
  const s = await student(page, request, 30);
  const [d] = await sql<{ s: string; f: string }>(request,
    `select to_char(start_date, 'FMDD Mon YYYY') s, to_char(school_finish_date(start_date, course_id), 'FMDD Mon YYYY') f from students where id = '${s.id}'`);
  await page.goto('/portal/school');
  const card = view(page).getByTestId('enrolment').filter({ hasText: s.name });
  await expect(card.getByTestId('cp-phase')).toHaveText('Expected to start');
  await expect(card.getByTestId('course-progress')).toContainText(d.s);
  await expect(card.getByTestId('course-progress')).toContainText(`Expected to finish ${d.f}`);
  await expect(card).not.toContainText('started');
  await expect(card.getByTestId('present-btn')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('in progress: student presses Present → teacher and owner told; counts and history', async ({ page, request }) => {
  const errors = watchErrors(page);
  await clock(request, '10:00');
  const s = await student(page, request, -9);
  await page.goto('/portal/school');
  const card = view(page).getByTestId('enrolment').filter({ hasText: s.name });
  await expect(card.getByTestId('cp-phase')).toHaveText('In progress');
  await expect(card.getByTestId('course-progress')).toContainText('Week 2 of 13');
  await expect(card.getByTestId('cp-today')).toHaveText('Today: not yet');
  await card.getByTestId('present-btn').click();
  await toast(page, 'Marked present');
  await expect(card.getByTestId('present-done')).toBeVisible();
  await expect(card.getByTestId('present-btn')).toHaveCount(0);
  await expect(card.getByTestId('cp-att')).toContainText('Present 1');

  // past school days with no Present are absent
  const [n] = await sql<{ absent: number }>(request, `select (school_att_summary('${s.id}')->>'absent')::int absent`);
  expect(n.absent).toBeGreaterThan(5);
  await expect(card.getByTestId('cp-att')).toContainText(`Absent ${n.absent}`);

  await card.getByTestId('att-toggle').click();
  const today = card.getByTestId('att-day').first();
  await expect(today.getByTestId('att-status')).toHaveText('Present');
  await expect(card.getByTestId('att-fix')).toHaveCount(0); // students cannot change days

  // teacher + owner alerts
  const alerts = await sql<{ email: string }>(request,
    `select st.email from notifications n join staff st on st.id = n.staff_id where n.title = 'Present: ${s.name}'`);
  const emails = alerts.map((a) => a.email);
  expect(emails).toContain('stylist@dantesras.test');
  expect(emails).toContain('owner@dantesras.test');
  expect(errors).toEqual([]);
});

test('after 7 pm the button closes; the 19:00 job marks absent and alerts teacher + owner', async ({ page, request }) => {
  await clock(request, '19:30');
  const s = await student(page, request, -3);
  await page.goto('/portal/school');
  const card = view(page).getByTestId('enrolment').filter({ hasText: s.name });
  await expect(card.getByTestId('present-closed')).toHaveText('Present closes at 7 pm – come back tomorrow.');
  await expect(card.getByTestId('present-btn')).toHaveCount(0);

  await sql(request, `select school_absent_job()`);
  const [a] = await sql<{ status: string }>(request, `select status from school_attendance where student_id = '${s.id}' and day = school_today()`);
  expect(a.status).toBe('absent');
  const alerts = await sql<{ email: string }>(request,
    `select st.email from notifications n join staff st on st.id = n.staff_id where n.title = 'Absent: ${s.name}'`);
  expect(alerts.map((x) => x.email)).toEqual(expect.arrayContaining(['stylist@dantesras.test', 'owner@dantesras.test']));
  // running it again does not alert twice
  await sql(request, `select school_absent_job()`);
  const again = await sql(request, `select 1 from notifications where title = 'Absent: ${s.name}'`);
  expect(again.length).toBe(alerts.length);
});

test('owner and teacher correct a day with a reason', async ({ page, browser, request }) => {
  const errors = watchErrors(page);
  await clock(request, '10:00');
  const s = await student(page, request, -9);

  // owner: School → student → Attendance → change an absent day to excused
  await loginAs(page, request, 'owner');
  await page.goto('/school');
  await view(page).locator('ion-searchbar input').fill(s.name);
  const row = view(page).getByTestId('student-row').filter({ hasText: s.name });
  await expect(row.getByTestId('cp-phase')).toHaveText('In progress');
  await row.click();
  const sheet = page.locator('ion-modal').filter({ hasText: 'Attendance' }).last();
  const absent = sheet.getByTestId('att-day').filter({ has: page.getByTestId('att-status').filter({ hasText: 'Absent' }) }).first();
  const day = await absent.getAttribute('data-day');
  await absent.getByTestId('att-fix').click();
  await absent.getByTestId('att-opt-excused').check();
  await expect(absent.getByTestId('att-save')).toBeDisabled();
  await absent.getByTestId('att-reason').fill('Sick – called the school');
  await absent.getByTestId('att-save').click();
  await toast(page, 'Attendance updated');
  const fixed = sheet.locator(`[data-testid="att-day"][data-day="${day}"]`);
  await expect(fixed.getByTestId('att-status')).toHaveText('Excused');
  await expect(fixed).toContainText('Sick – called the school');

  // teacher: My students → Attendance → mark today present (came but forgot to press)
  const ctx = await browser.newContext();
  const t = await ctx.newPage();
  await loginAs(t, request, 'stylist');
  await t.goto('/my-students');
  const mine = view(t).getByTestId('my-student').filter({ hasText: s.name });
  await expect(mine.getByTestId('cp-phase')).toHaveText('In progress');
  await mine.getByTestId('att-toggle').click();
  const today = mine.getByTestId('att-day').first();
  await today.getByTestId('att-fix').click();
  await today.getByTestId('att-opt-present').check();
  await today.getByTestId('att-reason').fill('Came in, forgot to press');
  await today.getByTestId('att-save').click();
  await expect(today.getByTestId('att-status')).toHaveText('Present');
  await expect(mine.getByTestId('cp-att')).toContainText('Present 1');
  await ctx.close();
  expect(errors).toEqual([]);
});

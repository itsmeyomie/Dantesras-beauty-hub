import { APIRequestContext, expect, Page, test } from '@playwright/test';
import { loginAs, modal, toast, view, watchErrors } from './helpers';

// School → Attendance tab: one day (present / absent / excused / not yet, correct with a reason),
// a summary per student (red below 75% or 3 absences in a row, PDF), and the student lists
// (expected to start, in progress, finished, completed, dropped out with the date and reason).

const SQL = 'http://localhost:54329/console/sql';
async function sql<T = Record<string, unknown>>(request: APIRequestContext, q: string): Promise<T[]> {
  const body = await (await request.post(SQL, { data: { sql: q } })).json();
  if (body.error) throw new Error(body.error);
  return body.rows as T[];
}
/** school clock: a Monday–Friday (today, or the next Monday on a weekend) at the given Kenya time */
async function clock(request: APIRequestContext, time: string) {
  await sql(request, `
    insert into school_clock(id, shift)
    select 1, (d + time '${time}') - (now() at time zone 'Africa/Nairobi')
      from (select (now() at time zone 'Africa/Nairobi')::date
                 + case extract(isodow from now() at time zone 'Africa/Nairobi') when 6 then 2 when 7 then 1 else 0 end as d) x
    on conflict (id) do update set shift = excluded.shift`);
}
/** a Hairdressing student (teacher: the test stylist) who started `offset` days from the school clock's today */
async function student(request: APIRequestContext, name: string, offset: number) {
  const [r] = await sql<{ id: string }>(request, `
    insert into students(name, phone, course_id, start_date, total_fee, teacher_id, created_at)
    select '${name}', '0711000222', c.id, school_today() + ${offset}, 24000,
           (select id from staff where email = 'stylist@dantesras.test'), now() - interval '60 days'
      from courses c where c.name = 'Hairdressing' returning id`);
  return r.id;
}
const uniq = (p: string) => `${p} ${Date.now() % 1_000_000}`;

async function openTab(page: Page) {
  await page.goto('/school?tab=attendance');
  await expect(view(page).getByTestId('att-module')).toBeVisible();
}

test.beforeEach(async ({ page, request }) => {
  await loginAs(page, request, 'owner');
});
test.afterEach(async ({ request }) => {
  await sql(request, `delete from school_clock`);
});

test('Day: present / not yet counts; correct a student to excused with a reason', async ({ page, request }) => {
  const errors = watchErrors(page);
  await clock(request, '10:00');
  const came = uniq('Came');
  const notYet = uniq('NotYet');
  const a = await student(request, came, -5);
  const b = await student(request, notYet, -5);
  await sql(request, `insert into school_attendance(student_id, day, status) values ('${a}', school_today(), 'present')`);

  await openTab(page);
  const v = view(page);
  const rowA = v.locator(`[data-testid="att-row"][data-id="${a}"]`);
  const rowB = v.locator(`[data-testid="att-row"][data-id="${b}"]`);
  await expect(rowA.getByTestId('att-row-status')).toHaveText('Present');
  await expect(rowB.getByTestId('att-row-status')).toHaveText('Not yet');
  expect(Number(await v.getByTestId('att-count-present').textContent())).toBeGreaterThanOrEqual(1);
  expect(Number(await v.getByTestId('att-count-open').textContent())).toBeGreaterThanOrEqual(1);
  const present = Number(await v.getByTestId('att-count-present').textContent());

  await rowB.getByTestId('att-row-fix').click();
  await rowB.getByTestId('att-row-opt-excused').check();
  await expect(rowB.getByTestId('att-row-save')).toBeDisabled();
  await rowB.getByTestId('att-row-reason').fill('Hospital visit');
  await rowB.getByTestId('att-row-save').click();
  await toast(page, 'Attendance updated');
  await expect(rowB.getByTestId('att-row-status')).toHaveText('Excused');
  await expect(rowB).toContainText('Hospital visit');
  await expect(v.getByTestId('att-count-present')).toHaveText(String(present));

  // an earlier day: nobody pressed → absent (or no school at the weekend)
  const [y] = await sql<{ d: string; sun: boolean }>(request, `select (school_today() - 1)::text d, extract(isodow from school_today() - 1) >= 6 sun`);
  await v.getByLabel('Day before').click();
  await expect(v.getByTestId('att-sheet-day')).toHaveAttribute('data-day', y.d);
  const before = v.locator(`[data-testid="att-row"][data-id="${a}"]`);
  if (y.sun) await expect(before).toHaveCount(0); // no school at the weekend
  else await expect(before.getByTestId('att-row-status')).toHaveText('Absent');
  expect(errors).toEqual([]);
});

test('Summary: 3 absences in a row is red; full attendance is not; PDF', async ({ page, request }) => {
  const errors = watchErrors(page);
  await clock(request, '10:00');
  const away = uniq('Away');
  const good = uniq('Good');
  const a = await student(request, away, -14);
  const g = await student(request, good, -14);
  await sql(request, `insert into school_attendance(student_id, day, status)
    select '${g}', d::date, 'present' from generate_series((school_today() - 14)::timestamp, school_today()::timestamp, interval '1 day') d
     where extract(isodow from d) <> 7`);

  await openTab(page);
  const v = view(page);
  await v.getByTestId('att-view-summary').click();
  await v.getByTestId('att-period').selectOption('course');
  const rowA = v.locator(`[data-testid="att-sum-row"][data-id="${a}"]`);
  const rowG = v.locator(`[data-testid="att-sum-row"][data-id="${g}"]`);
  await expect(rowA).toHaveClass(/red/);
  await expect(rowA.getByTestId('att-why')).toContainText('days in a row');
  await expect(rowA.getByTestId('att-sum-rate')).toHaveText('0%');
  await expect(rowG).not.toHaveClass(/red/);
  await expect(rowG.getByTestId('att-sum-rate')).toHaveText('100%');
  await expect(v.getByTestId('att-attention')).toContainText('need');

  await v.getByTestId('att-only-red').check();
  await expect(rowA).toBeVisible();
  await expect(rowG).toHaveCount(0);
  await v.getByTestId('att-only-red').uncheck();

  if (test.info().project.name === 'desktop') {
    const dl = page.waitForEvent('download');
    await v.getByTestId('att-pdf').click();
    expect((await dl).suggestedFilename()).toMatch(/^attendance-.*\.pdf$/);
  }
  // tapping a row opens the student
  await rowG.click();
  await expect(modal(page).getByText('Payment history')).toBeVisible();
  expect(errors).toEqual([]);
});

test('Dropped out needs a reason; shows in the lists with the date; no more absences after', async ({ page, request }) => {
  const errors = watchErrors(page);
  await clock(request, '10:00');
  const name = uniq('Leaver');
  const id = await student(request, name, -10);
  const soon = uniq('Soon');
  await student(request, soon, 20);

  await page.goto('/school');
  await view(page).locator('ion-searchbar input').fill(name);
  await view(page).getByTestId('student-row').filter({ hasText: name }).click();
  await page.locator('ion-modal').last().getByRole('button', { name: 'Edit' }).click();
  const f = page.locator('ion-modal').filter({ hasText: 'Edit student' }).last();
  await f.locator('ion-select').filter({ hasText: 'Status' }).click();
  await page.locator('ion-popover').last().getByText('Dropped out').click();
  await expect(f.getByTestId('student-ended')).toBeVisible();
  await f.getByRole('button', { name: 'Save' }).click();
  await toast(page, 'Please give the reason they dropped out');
  await f.getByTestId('student-end-reason').locator('input').fill('Moved to Nakuru');
  await f.getByRole('button', { name: 'Save' }).click();
  await toast(page, 'Student saved');

  const [s] = await sql<{ ended: string; can_mark: boolean }>(request,
    `select ended_at::text ended, (school_att_summary(id)->>'can_mark')::boolean can_mark from students where id = '${id}'`);
  expect(s.can_mark).toBe(false);
  expect(s.ended).toBeTruthy();

  await openTab(page);
  const v = view(page);
  await v.getByTestId('att-view-lists').click();
  const dropped = v.getByTestId('att-list-row').filter({ hasText: name });
  await expect(dropped).toHaveAttribute('data-group', 'dropped');
  await expect(dropped.getByTestId('att-dropped-why')).toHaveText('Moved to Nakuru');
  await expect(dropped.getByTestId('att-dropped-when')).toContainText('Left');
  await expect(v.getByTestId('att-list-row').filter({ hasText: soon })).toHaveAttribute('data-group', 'upcoming');

  // the 19:00 job leaves them alone
  await clock(request, '19:30');
  await sql(request, `select school_absent_job()`);
  const rows = await sql(request, `select 1 from school_attendance where student_id = '${id}' and day = school_today()`);
  expect(rows.length).toBe(0);
  expect(errors).toEqual([]);
});

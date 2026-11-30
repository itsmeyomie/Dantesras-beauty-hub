import { APIRequestContext, expect, Page, test } from '@playwright/test';
import { loginAs, view } from './helpers';
import { newPhone, signIn } from './portal-helpers';

// The attendance screens fit the screen: nothing sticks out past the right edge (phone and desktop).
// Wide tables may scroll inside their own card, never the page. Screenshots are kept for a look.

const SQL = 'http://localhost:54329/console/sql';
async function sql<T = Record<string, unknown>>(request: APIRequestContext, q: string): Promise<T[]> {
  const body = await (await request.post(SQL, { data: { sql: q } })).json();
  if (body.error) throw new Error(body.error);
  return body.rows as T[];
}
async function clock(request: APIRequestContext) {
  await sql(request, `insert into school_clock(id, shift)
    select 1, (d + time '10:00') - (now() at time zone 'Africa/Nairobi')
      from (select (now() at time zone 'Africa/Nairobi')::date
                 + case when extract(isodow from now() at time zone 'Africa/Nairobi') = 7 then 1 else 0 end as d) x
    on conflict (id) do update set shift = excluded.shift`);
}

/** elements whose right edge is past the screen (inside a sideways-scrolling box is fine) */
async function overflow(page: Page) {
  return page.evaluate(() => {
    const w = window.innerWidth;
    const out: string[] = [];
    const root = document.querySelector('ion-router-outlet .ion-page:not(.ion-page-hidden):last-of-type') ?? document.body;
    const scope = [...document.querySelectorAll('ion-modal.show-modal')].pop() ?? root;
    for (const el of scope.querySelectorAll<HTMLElement>('*')) {
      const r = el.getBoundingClientRect();
      if (!r.width || r.right <= w + 1) continue;
      let p: HTMLElement | null = el.parentElement, inScroller = false;
      while (p && p !== scope) {
        const ox = getComputedStyle(p).overflowX;
        if ((ox === 'auto' || ox === 'scroll' || ox === 'hidden') && p.getBoundingClientRect().right <= w + 1) { inScroller = true; break; }
        p = p.parentElement;
      }
      if (!inScroller) out.push(`${el.tagName.toLowerCase()}.${el.className} → ${Math.round(r.right)} > ${w}`);
    }
    // text spilling out of a card or row (a box can fit while its text does not)
    for (const el of scope.querySelectorAll<HTMLElement>('.card, .p-card, .lrow, .srow, .drow, .cbox')) {
      if (el.getBoundingClientRect().width && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === 'visible')
        out.push(`text spills out of ${el.className} (${el.scrollWidth} > ${el.clientWidth})`);
    }
    return out.slice(0, 8);
  });
}
async function check(page: Page, name: string) {
  await page.waitForTimeout(600);
  await page.screenshot({ path: `e2e-results/fit/${test.info().project.name}-${name}.png`, fullPage: false });
  expect(await overflow(page), name).toEqual([]);
}

test.afterEach(async ({ request }) => {
  await sql(request, `delete from school_clock`);
});

test('owner Attendance tab, student page and the client School page fit the screen', async ({ page, request, browser }) => {
  await clock(request);
  const name = `Wide Fit Student With A Long Name ${Date.now() % 100000}`;
  const [st] = await sql<{ id: string }>(request, `
    insert into students(name, phone, course_id, start_date, total_fee, teacher_id, created_at)
    select '${name}', '0711000444', c.id, school_today() - 15, 24000,
           (select id from staff where email = 'stylist@dantesras.test'), now() - interval '60 days'
      from courses c where c.name = 'Hairdressing' returning id`);
  await sql(request, `insert into school_attendance(student_id, day, status, reason) values ('${st.id}', school_today() - 1, 'excused', 'A long reason about a hospital visit with the guardian present')`);

  await loginAs(page, request, 'owner');
  await page.goto('/school?tab=attendance');
  const v = view(page);
  await expect(v.getByTestId('att-module')).toBeVisible();
  await expect(v.getByTestId('att-row').first()).toBeVisible();
  await check(page, 'att-day');
  await v.locator(`[data-testid="att-row"][data-id="${st.id}"]`).getByTestId('att-row-fix').click();
  await check(page, 'att-day-edit');

  await v.getByTestId('att-view-summary').click();
  await v.getByTestId('att-period').selectOption('course');
  await expect(v.getByTestId('att-sum-row').first()).toBeVisible();
  await check(page, 'att-summary');

  await v.getByTestId('att-view-lists').click();
  await expect(v.getByTestId('att-group').first()).toBeVisible();
  await check(page, 'att-lists');

  await page.goto('/school');
  await v.locator('ion-searchbar input').fill(name);
  await expect(v.getByTestId('student-row').first()).toBeVisible();
  await check(page, 'students-list');
  await v.getByTestId('student-row').filter({ hasText: name }).click();
  await expect(page.locator('ion-modal.show-modal').getByText('Attendance')).toBeVisible();
  await check(page, 'student-page');

  // teacher
  const ctx = await browser.newContext({ ...test.info().project.use });
  const t = await ctx.newPage();
  await loginAs(t, request, 'stylist');
  await t.goto('/my-students');
  const mine = view(t).getByTestId('my-student').filter({ hasText: name });
  await mine.getByTestId('att-toggle').click();
  await expect(mine.getByTestId('att-day').first()).toBeVisible();
  await check(t, 'my-students');
  await ctx.close();

  // student (client app)
  const c = await browser.newContext({ ...test.info().project.use });
  const p = await c.newPage();
  const client = `Fit Client ${Date.now() % 100000}`;
  await signIn(p, newPhone(), client);
  await sql(request, `insert into students(name, phone, course_id, start_date, total_fee, client_id, teacher_id, created_at)
    select '${client}', '0711000555', co.id, school_today() - 9, 20000,
           (select id from clients where name = '${client}' order by created_at desc limit 1),
           (select id from staff where email = 'stylist@dantesras.test'), now() - interval '60 days'
      from courses co where co.name = 'Nail technology'`);
  await p.goto('/portal/school');
  const card = view(p).getByTestId('enrolment').first();
  await expect(card.getByTestId('present-btn')).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  await check(p, 'client-school');
  await card.getByTestId('att-toggle').click();
  await expect(card.getByTestId('att-day').first()).toBeVisible();
  await check(p, 'client-attendance');
  await c.close();
});

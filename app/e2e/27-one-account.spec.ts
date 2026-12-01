import { APIRequestContext, expect, test } from '@playwright/test';
import { loginAs, view } from './helpers';
import { newPhone, signIn } from './portal-helpers';

// One set of details = one account, for everyone: staff, clients and the owner share one list of emails and phones.
// Refused sign-ups tell the person and alert the owner; the staff sign-up needs the emailed code; devices can be signed out.

const REST = 'http://localhost:54329/rest/v1';
const SQL = 'http://localhost:54329/console/sql';
async function sql<T = Record<string, unknown>>(request: APIRequestContext, q: string): Promise<T[]> {
  const body = await (await request.post(SQL, { data: { sql: q } })).json();
  if (body.error || body.message) throw new Error(body.error ?? body.message);
  return body.rows as T[];
}
const tag = () => Date.now().toString(36).slice(-5) + Math.floor(Math.random() * 99);
const num = (add = 0) => `07${String(Date.now() + add).slice(-8)}`;

test('database: a staff email or phone cannot become a client (and the other way round)', async ({ request }) => {
  const t = tag();
  const email = `dup.${t}@example.com`;
  const phone = num();
  await sql(request, `insert into staff(name, email, phone, roles, active) values ('Dup Staff ${t}', '${email}', '${phone}', array['stylist'], false)`);
  await expect(sql(request, `insert into clients(name, email) values ('Client A', '${email.toUpperCase()}')`)).rejects.toThrow(/staff account.*email/);
  await expect(sql(request, `insert into clients(name, phone) values ('Client B', '${phone.replace(/^0/, '+254 ')}')`)).rejects.toThrow(/staff account.*phone/);
  const cp = num(7);
  await sql(request, `insert into clients(name, email, phone) values ('Dup Client ${t}', 'c.${email}', '${cp}')`);
  await expect(sql(request, `insert into staff(name, email, roles) values ('Staff Z', 'C.${email}', array['stylist'])`)).rejects.toThrow(/client account.*email/);
  await expect(sql(request, `insert into staff(name, phone, roles) values ('Staff Y', '${cp}', array['stylist'])`)).rejects.toThrow(/client account.*phone/);
  await expect(sql(request, `insert into staff(name, phone, roles) values ('Staff X', '${phone}', array['stylist'])`)).rejects.toThrow(/staff account.*phone/);
  const [c] = await sql<{ id: string }>(request, `insert into clients(name, email) values ('Mover ${t}', 'mover.${email}') returning id`);
  await expect(sql(request, `update clients set email = '${email}' where id = '${c.id}'`)).rejects.toThrow(/already/);
});

test('a staff email cannot open a client account – the person is told and the owner is alerted', async ({ request }) => {
  const t = tag();
  const email = `staff.${t}@example.com`;
  await sql(request, `insert into staff(name, email, roles, active, account_status) values ('Mary Stylist ${t}', '${email}', array['stylist'], true, 'approved')`);
  const r = await request.post(`${REST}/rpc/portal_test_google`, { data: { p_email: email, p_name: `Visitor ${t}` } });
  const text = JSON.stringify(await r.json());
  expect(text).toMatch(/staff account/);
  expect(text).toContain('Mary');
  expect(text).not.toContain('Stylist'); // first name only
  const alerts = await sql<{ body: string }>(request, `select body from notifications where title = 'Second account refused' and body like '%Visitor ${t}%' limit 1`);
  expect(alerts[0]?.body ?? '').toContain('staff account');
  expect((await sql(request, `select 1 from clients where lower(email) = '${email}'`)).length).toBe(0);
});

test('staff sign-up: needs the emailed code; a taken email is refused and the owner is alerted', async ({ page, request }) => {
  const t = tag();
  const clientEmail = `client.${t}@example.com`;
  await sql(request, `insert into clients(name, email) values ('Taken Client ${t}', '${clientEmail}')`);
  await page.goto('/staff/sign-in');
  const v = view(page);
  await v.getByTestId('tab-create').click();
  await v.getByTestId('su-name').fill(`New Hire ${t}`);
  await v.getByTestId('su-email').fill(clientEmail);
  await v.getByTestId('su-phone').fill('0799 ' + String(Date.now() % 1_000_000).padStart(6, '0'));
  await v.getByTestId('su-password').fill('secret12');
  await v.locator('[data-role="stylist"]').click();
  await v.getByTestId('su-submit').click();
  await expect(v.getByTestId('su-code')).toBeVisible();
  const dev = (await v.getByTestId('su-dev-code').locator('strong').textContent())!.trim();
  await v.getByTestId('su-code').fill(dev === '000000' ? '111111' : '000000');
  await v.getByTestId('su-verify').click();
  await expect(v.getByTestId('su-error')).toContainText(/Wrong code/);
  await v.getByTestId('su-code').fill(dev);
  await v.getByTestId('su-verify').click();
  await expect(v.getByTestId('su-error')).toContainText('client account');
  await expect(v.getByTestId('su-error')).toContainText('Taken');
  expect((await sql(request, `select 1 from staff where lower(email) = '${clientEmail}'`)).length).toBe(0);
  const a = await sql<{ body: string }>(request, `select body from notifications where title = 'Second account refused' and body like '%New Hire ${t}%'`);
  expect(a.length).toBeGreaterThan(0);
});

test('client: changing the email needs a code, and a staff email is refused', async ({ page, request }) => {
  const t = tag();
  await signIn(page, newPhone(), `Changer ${t}`);
  await page.goto('/portal/account');
  const v = view(page);
  const staffEmail = `taken.staff.${t}@example.com`;
  await sql(request, `insert into staff(name, email, roles, active, account_status) values ('Taken Staff ${t}', '${staffEmail}', array['stylist'], true, 'approved')`);
  async function change(email: string) {
    await v.getByTestId('acc-new-email').fill(email);
    await v.getByTestId('acc-email-send').click();
    const code = (await v.getByTestId('acc-dev-code').locator('strong').textContent())!.trim();
    await v.getByTestId('acc-email-code').fill(code);
    await v.getByTestId('acc-email-confirm').click();
  }
  await v.getByTestId('acc-email-change').click();
  await change(staffEmail);
  await expect(v.getByText(/staff account/)).toBeVisible();
  // a free email works after the code
  await page.reload();
  const free = `free.${t}@example.com`;
  await v.getByTestId('acc-email-change').click();
  await change(free);
  await expect(v.getByTestId('acc-email')).toHaveText(free);
});

test('where you are signed in: a second device alerts, and can be signed out', async ({ page, browser, request }) => {
  async function signInStaff(p: import('@playwright/test').Page) {
    await p.goto('/staff/sign-in');
    await view(p).getByTestId('su-email').fill('stylist@dantesras.test');
    await view(p).getByTestId('su-password').fill('test1234');
    await view(p).getByTestId('su-submit').click();
    await p.waitForFunction(() => !location.pathname.includes('sign-in'));
  }
  await signInStaff(page);
  await page.goto('/me');
  await expect(view(page).getByTestId('device-row').first()).toBeVisible();
  const ctx = await browser.newContext({ ...test.info().project.use, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36' });
  const p2 = await ctx.newPage();
  await signInStaff(p2);
  await p2.waitForTimeout(1000);
  const notes = await sql<{ body: string }>(request, `select n.body from notifications n join staff s on s.id = n.staff_id where s.email = 'stylist@dantesras.test' and n.title = 'New sign-in' order by n.created_at desc limit 1`);
  expect(notes[0]?.body ?? '').toContain('Your account was opened on');
  await p2.goto('/me');
  const rows = view(p2).getByTestId('device-row');
  await expect(rows.first()).toBeVisible();
  const before = await rows.count();
  expect(before).toBeGreaterThanOrEqual(2);
  await view(p2).locator('[data-testid="device-row"][data-current="false"]').first().getByTestId('device-out').click();
  await expect(rows).toHaveCount(before - 1);
  await ctx.close();
});

test('owner sees records that share details (old ones are left as they are)', async ({ page, request }) => {
  const t = tag();
  await sql(request, `alter table clients disable trigger clients_unique_details`);
  try {
    await sql(request, `insert into clients(name, email) select 'Old Twin ${t}', email from staff where email = 'stylist@dantesras.test'`);
  } finally {
    await sql(request, `alter table clients enable trigger clients_unique_details`);
  }
  await loginAs(page, request, 'owner');
  await page.goto('/staff-list');
  const o = view(page).getByTestId('overlaps');
  await expect(o).toBeVisible();
  await expect(o).toContainText(`Old Twin ${t}`);
  await sql(request, `delete from clients where name = 'Old Twin ${t}'`);
});

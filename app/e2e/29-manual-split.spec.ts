import { APIRequestContext, expect, test } from '@playwright/test';
import { STAFF, fill, loginAs, ownerApi, toast, view } from './helpers';

// Checkout: whoever checks the client out types what each person gets (My earnings, salon);
// the owner amount is the rest. Example: Client A, KSh 1,600 → My earnings 500, salon 300, owner 800.
// The amounts add up in My earnings; the owner is alerted; the split cannot be read back by the stylist.

const API = 'http://localhost:54329/rest/v1';
const H = { Prefer: 'return=representation' };
const sqlUrl = 'http://localhost:54329/console/sql';
async function sql<T = Record<string, unknown>>(request: APIRequestContext, q: string): Promise<T[]> {
  const b = await (await request.post(sqlUrl, { data: { sql: q } })).json();
  if (b.error || b.message) throw new Error(b.error ?? b.message);
  return b.rows as T[];
}
async function wanjiku(request: APIRequestContext) {
  const rows = await (await (await ownerApi(request)).get(`${API}/staff?select=id&name=eq.Wanjiku%20Kamau`)).json();
  return rows[0].id as string;
}
async function balance(request: APIRequestContext, id: string) {
  const r = (await (await (await ownerApi(request)).get(`${API}/v_staff_balances?select=commission_total,unpaid&staff_id=eq.${id}`)).json())[0];
  return { commission: Number(r.commission_total), unpaid: Number(r.unpaid) };
}
async function job(request: APIRequestContext, guest: string, staffId: string, price = 1600) {
  const api = await ownerApi(request);
  const [b] = await (await api.post(`${API}/bookings`, { headers: H, data: { channel: 'salon', duration_min: 60, status: 'in_progress', scheduled_at: new Date().toISOString(), guest_name: guest } })).json();
  await api.post(`${API}/booking_services`, { data: { booking_id: b.id, service_id: null, name: 'Knotless', price } });
  await api.post(`${API}/booking_staff`, { data: { booking_id: b.id, staff_id: staffId, part: 'main' } });
  return b.id as string;
}
const tag = () => Date.now().toString(36).slice(-5);

test('stylist types My earnings 500 and salon 300 → owner 800; recorded, adds up, owner alerted', async ({ page, request }) => {
  const w = await wanjiku(request);
  const before = await balance(request, w);
  const guest = `Client A ${tag()}`;
  const a = await job(request, guest, w);
  await loginAs(page, request, 'stylist');
  await page.goto(`/checkout?booking=${a}`);
  const v = view(page);
  await expect(v.getByTestId('manual-note')).toBeVisible();
  const box = v.getByTestId('pay-split');
  await expect(box).toBeVisible();

  // blank boxes: cannot record yet
  await fill(v.locator('app-payment-entry').first(), 'Amount', '1600');
  await v.locator('ion-button').filter({ hasText: 'Complete sale' }).click();
  await toast(page, 'Type the amounts for this sale');

  // more than the total is refused
  await fill(box, 'My earnings (KSh)', '1500');
  await fill(box, 'Salon (KSh)', '300');
  await expect(box.getByTestId('split-owner')).toHaveText('KSh -200');
  await v.locator('ion-button').filter({ hasText: 'Complete sale' }).click();
  await toast(page, 'more than the services');

  // the example: 500 + 300 → owner 800
  await fill(box, 'My earnings (KSh)', '500');
  await fill(box, 'Salon (KSh)', '300');
  await expect(box.getByTestId('split-owner')).toHaveText('KSh 800');
  await v.locator('ion-button').filter({ hasText: 'Complete sale' }).click();
  await expect(v.getByText('Sale recorded')).toBeVisible();

  const mid = await balance(request, w);
  expect(mid.commission - before.commission).toBe(500);
  expect(mid.unpaid - before.unpaid).toBe(500);

  // the owner was told what was typed
  const n = await sql<{ body: string }>(request, `select n.body from notifications n join staff s on s.id = n.staff_id where 'owner' = any(s.roles) and n.title = 'Pay entered at checkout' and n.body like '%${guest}%'`);
  expect(n.length).toBeGreaterThan(0);
  expect(n[0].body).toContain('stylist KSh 500');
  expect(n[0].body).toContain('salon KSh 300');
  expect(n[0].body).toContain('you keep KSh 800');

  // a second sale adds on: 400 + 200 → +400
  const g2 = `Client B ${tag()}`;
  const b = await job(request, g2, w);
  await page.goto(`/checkout?booking=${b}`);
  await fill(v.getByTestId('pay-split'), 'My earnings (KSh)', '400');
  await fill(v.getByTestId('pay-split'), 'Salon (KSh)', '200');
  await expect(v.getByTestId('pay-split').getByTestId('split-owner')).toHaveText('KSh 1,000');
  await fill(v.locator('app-payment-entry').first(), 'Amount', '1600');
  await v.locator('ion-button').filter({ hasText: 'Complete sale' }).click();
  await expect(v.getByText('Sale recorded')).toBeVisible();
  const after = await balance(request, w);
  expect(after.commission - before.commission).toBe(900);
  expect(after.unpaid - before.unpaid).toBe(900);

  // My earnings shows each job's amount; the owner's share is not on the stylist's screen
  await page.goto('/my-earnings');
  const line = view(page).getByTestId('pay-breakdown').getByTestId('pb-line').filter({ hasText: guest });
  await expect(line.getByTestId('pb-line-amount')).toHaveText('KSh 500');
  await expect(view(page).getByTestId('pay-breakdown')).not.toContainText('800');

  // the stylist still cannot read the split from the database
  const tok = (await (await request.post(`${API}/rpc/staff_login`, { data: { p_email: STAFF.stylist, p_password: 'test1234' } })).json()).token;
  const r = await request.get(`${API}/sales?select=pay_split&limit=1`, { headers: { 'x-staff-token': tok } });
  expect(r.ok()).toBeFalsy();
});

test('amounts for someone not on the job, or negative, or too big are refused by the database', async ({ request }) => {
  const w = await wanjiku(request);
  const api = await ownerApi(request);
  const esther = (await (await api.get(`${API}/staff?select=id&name=eq.Esther%20Muthoni`)).json())[0].id;
  const id = await job(request, `Guard ${tag()}`, w);
  const tok = (await (await request.post(`${API}/rpc/staff_login`, { data: { p_email: STAFF.stylist, p_password: 'test1234' } })).json()).token;
  const base = { booking_id: id, guest_name: 'x', channel: 'salon', discount: 0, items: [{ kind: 'service', name: 'Knotless', qty: 1, unit_price: 1600 }],
    staff: [{ staff_id: w, share_pct: 100 }], payments: [{ method: 'cash', amount: 1600 }] };
  const go = (pay: unknown) => request.post(`${API}/rpc/checkout`, { headers: { 'x-staff-token': tok }, data: { p: { ...base, pay } } });
  expect(await (await go({ salon_fee: 300, people: { [esther]: 500 } })).text()).toContain('not on this job');
  expect(await (await go({ salon_fee: -5, people: { [w]: 500 } })).text()).toContain('negative');
  expect(await (await go({ salon_fee: 1000, people: { [w]: 700 } })).text()).toContain('more than the services');
});

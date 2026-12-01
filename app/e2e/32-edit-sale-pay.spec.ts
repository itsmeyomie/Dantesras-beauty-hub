import { APIRequestContext, expect, test } from '@playwright/test';
import { STAFF, fill, loginAs, ownerApi, view } from './helpers';

// After checkout, the person who checked the sale out (and the owner) can put the amounts right, with a reason.
// Each change is kept (old → new, reason, who), My earnings moves by the difference, the owner is told.

const API = 'http://localhost:54329/rest/v1';
const H = { Prefer: 'return=representation' };
const sqlUrl = 'http://localhost:54329/console/sql';
async function sql<T = Record<string, unknown>>(request: APIRequestContext, q: string): Promise<T[]> {
  const b = await (await request.post(sqlUrl, { data: { sql: q } })).json();
  if (b.error || b.message) throw new Error(b.error ?? b.message);
  return b.rows as T[];
}
async function token(request: APIRequestContext, role: keyof typeof STAFF) {
  return (await (await request.post(`${API}/rpc/staff_login`, { data: { p_email: STAFF[role], p_password: 'test1234' } })).json()).token as string;
}
const wanjikuId = async (request: APIRequestContext) =>
  (await (await (await ownerApi(request)).get(`${API}/staff?select=id&name=eq.Wanjiku%20Kamau`)).json())[0].id as string;
async function balance(request: APIRequestContext, id: string) {
  const r = (await (await (await ownerApi(request)).get(`${API}/v_staff_balances?select=commission_total,unpaid,earned_total&staff_id=eq.${id}`)).json())[0];
  return { commission: Number(r.commission_total), unpaid: Number(r.unpaid), earned: Number(r.earned_total) };
}
async function job(request: APIRequestContext, guest: string, staffId: string) {
  const api = await ownerApi(request);
  const [b] = await (await api.post(`${API}/bookings`, { headers: H, data: { channel: 'salon', duration_min: 60, status: 'in_progress', scheduled_at: new Date().toISOString(), guest_name: guest } })).json();
  await api.post(`${API}/booking_services`, { data: { booking_id: b.id, service_id: null, name: 'Knotless', price: 1600 } });
  await api.post(`${API}/booking_staff`, { data: { booking_id: b.id, staff_id: staffId, part: 'main' } });
  return b.id as string;
}
const call = (request: APIRequestContext, tok: string, fn: string, data: unknown) =>
  request.post(`${API}/rpc/${fn}`, { headers: { 'x-staff-token': tok }, data });
const tag = () => Date.now().toString(36).slice(-5);

test('stylist fixes her own sale after checkout: 500 → 400 with a reason; adds up; history; owner told', async ({ page, request }) => {
  const w = await wanjikuId(request);
  const before = await balance(request, w);
  const guest = `Fix ${tag()}`;
  const id = await job(request, guest, w);
  await loginAs(page, request, 'stylist');
  await page.goto(`/checkout?booking=${id}`);
  const v = view(page);
  await fill(v.getByTestId('pay-split'), 'My earnings (KSh)', '500');
  await fill(v.getByTestId('pay-split'), 'Salon (KSh)', '300');
  await fill(v.locator('app-payment-entry').first(), 'Amount', '1600');
  await v.locator('ion-button').filter({ hasText: 'Complete sale' }).click();
  await expect(v.getByText('Sale recorded')).toBeVisible();
  expect((await balance(request, w)).unpaid - before.unpaid).toBe(500);

  await v.getByTestId('co-edit-pay').click();
  const sheet = page.locator('ion-modal.show-modal');
  await expect(sheet.getByTestId(`pe-person-${w}`)).toHaveValue('500');
  await expect(sheet.getByTestId('pe-salon')).toHaveValue('300');
  await expect(sheet.getByTestId('pe-owner')).toHaveText('KSh 800');
  await sheet.getByTestId(`pe-person-${w}`).fill('400');
  await expect(sheet.getByTestId('pe-owner')).toHaveText('KSh 900');
  await sheet.getByTestId('pe-save').click();
  await expect(sheet.getByTestId('pe-error')).toContainText('reason'); // a reason is needed
  await sheet.getByTestId('pe-reason').fill('Typed 500, it was 400');
  await sheet.getByTestId('pe-save').click();
  await expect(page.locator('ion-toast').filter({ hasText: 'Amounts changed' }).last()).toBeVisible();

  const after = await balance(request, w);
  expect(after.unpaid - before.unpaid).toBe(400);
  expect(after.earned - before.earned).toBe(400);
  // owner was told what changed and why
  const n = await sql<{ body: string }>(request, `select n.body from notifications n join staff s on s.id = n.staff_id where 'owner' = any(s.roles) and n.title = 'Pay changed on a sale' and n.body like '%${guest}%'`);
  expect(n[0]?.body ?? '').toContain('Typed 500, it was 400');
  expect(n[0]?.body ?? '').toContain('500 → 400');

  // a second fix adds on top, and the history shows both
  await v.getByTestId('co-edit-pay').click();
  await expect(sheet.getByTestId(`pe-person-${w}`)).toHaveValue('400');
  await sheet.getByTestId(`pe-person-${w}`).fill('450');
  await sheet.getByTestId('pe-reason').fill('Tip added');
  await sheet.getByTestId('pe-save').click();
  await expect(page.locator('ion-toast').filter({ hasText: 'Amounts changed' }).last()).toBeVisible();
  expect((await balance(request, w)).unpaid - before.unpaid).toBe(450);
  await v.getByTestId('co-edit-pay').click();
  await expect(sheet.getByTestId('pe-history')).toHaveCount(2);
  await expect(sheet.getByTestId('pe-history').last()).toContainText('Tip added');
});

test('only the person who checked out, and the owner, can edit; rules and already-paid pay', async ({ request }) => {
  const w = await wanjikuId(request);
  const stylist = await token(request, 'stylist');
  const reception = await token(request, 'receptionist');
  const owner = await token(request, 'owner');
  const guest = `Rules ${tag()}`;
  const id = await job(request, guest, w);
  const co = await call(request, stylist, 'checkout', { p: { booking_id: id, guest_name: guest, channel: 'salon', discount: 0,
    items: [{ kind: 'service', name: 'Knotless', qty: 1, unit_price: 1600 }], staff: [{ staff_id: w, share_pct: 100 }],
    payments: [{ method: 'cash', amount: 1600 }], pay: { salon_fee: 300, people: { [w]: 500 } } } });
  expect(co.ok(), await co.text()).toBeTruthy();
  const sale = (await co.json()) as string;

  // someone else (reception) cannot see or change it
  expect((await (await call(request, reception, 'sale_pay_get', { p_sale: sale })).json()).can_edit).toBe(false);
  expect(await (await call(request, reception, 'sale_pay_edit', { p_sale: sale, p: { salon_fee: 300, people: { [w]: 100 }, reason: 'x' } })).text()).toContain('Only the person who checked this out');

  const bad = (p: unknown) => call(request, stylist, 'sale_pay_edit', { p_sale: sale, p });
  expect(await (await bad({ salon_fee: 300, people: { [w]: 400 }, reason: '' })).text()).toContain('reason');
  expect(await (await bad({ salon_fee: 300, people: { [w]: -1 }, reason: 'x' })).text()).toContain('negative');
  expect(await (await bad({ salon_fee: 1000, people: { [w]: 700 }, reason: 'x' })).text()).toContain('more than the services');
  const esther = (await (await (await ownerApi(request)).get(`${API}/staff?select=id&name=eq.Esther%20Muthoni`)).json())[0].id;
  expect(await (await bad({ salon_fee: 300, people: { [esther]: 100 }, reason: 'x' })).text()).toContain('not on this job');

  // the job's KSh 500 was already paid out: the fix becomes the difference on her next pay
  const api = await ownerApi(request);
  await api.post(`${API}/staff_payouts`, { data: { staff_id: w, kind: 'payout', amount: 500, method: 'cash' } });
  const b0 = await balance(request, w);
  expect((await call(request, stylist, 'sale_pay_edit', { p_sale: sale, p: { salon_fee: 300, people: { [w]: 600 }, reason: 'Forgot the tip' } })).ok()).toBeTruthy();
  expect((await balance(request, w)).unpaid - b0.unpaid).toBe(100);
  // the owner can fix any sale, with a reason
  const o = await call(request, owner, 'sale_pay_edit', { p_sale: sale, p: { salon_fee: 300, people: { [w]: 550 }, reason: 'Owner correction' } });
  expect(o.ok(), await o.text()).toBeTruthy();
  expect((await balance(request, w)).unpaid - b0.unpaid).toBe(50);
});

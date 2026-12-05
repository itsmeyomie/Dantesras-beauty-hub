import { APIRequestContext, expect, test } from '@playwright/test';
import { STAFF, loginAs, modal, ownerApi, view } from './helpers';

// A late entry: the owner (and staff the owner allows) can put a sale on the day it really happened.
// The sale, its payments and the commission move together; a reason is needed; every change is kept; the owner is told.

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
const call = (request: APIRequestContext, tok: string, fn: string, data: unknown) =>
  request.post(`${API}/rpc/${fn}`, { headers: { 'x-staff-token': tok }, data });
const staffId = async (request: APIRequestContext, name: string) =>
  (await (await (await ownerApi(request)).get(`${API}/staff?select=id&name=eq.${encodeURIComponent(name)}`)).json())[0].id as string;
const tag = () => Date.now().toString(36).slice(-5);
const nairobi = (offset: number) => {
  const d = new Date(Date.now() + offset * 86400000);
  return d.toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });
};

async function sale(request: APIRequestContext, guest: string, by: string) {
  const w = await staffId(request, 'Wanjiku Kamau');
  const api = await ownerApi(request);
  const [b] = await (await api.post(`${API}/bookings`, { headers: H, data: { channel: 'salon', duration_min: 60, status: 'in_progress', scheduled_at: new Date().toISOString(), guest_name: guest } })).json();
  await api.post(`${API}/booking_services`, { data: { booking_id: b.id, service_id: null, name: 'Knotless', price: 1600 } });
  await api.post(`${API}/booking_staff`, { data: { booking_id: b.id, staff_id: w, part: 'main' } });
  const co = await call(request, by, 'checkout', { p: { booking_id: b.id, guest_name: guest, channel: 'salon', discount: 0,
    items: [{ kind: 'service', name: 'Knotless', qty: 1, unit_price: 1600 }], staff: [{ staff_id: w, share_pct: 100 }],
    payments: [{ method: 'cash', amount: 1600 }], pay: { salon_fee: 300, people: { [w]: 500 } } } });
  expect(co.ok(), await co.text()).toBeTruthy();
  return (await co.json()) as string;
}
const day = async (request: APIRequestContext, id: string) =>
  (await sql<{ d: string }>(request, `select to_char(sold_at at time zone 'Africa/Nairobi', 'YYYY-MM-DD') d from sales where id = '${id}'`))[0].d;

test('owner moves a late sale to yesterday; sale, payment and commission move together; kept in history', async ({ request }) => {
  const owner = await token(request, 'owner');
  const stylist = await token(request, 'stylist');
  const id = await sale(request, `Late ${tag()}`, stylist);
  expect(await day(request, id)).toBe(nairobi(0));

  // a reason is needed, the future and "too far back" are refused, and the same day is refused
  const set = (tok: string, date: string, reason: string) => call(request, tok, 'sale_date_set', { p_sale: id, p_date: date, p_reason: reason });
  expect(await (await set(owner, nairobi(-1), '')).text()).toContain('reason');
  expect(await (await set(owner, nairobi(1), 'x')).text()).toContain('today or an earlier day');
  expect(await (await set(owner, nairobi(-40), 'x')).text()).toContain('31 days');
  expect(await (await set(owner, nairobi(0), 'x')).text()).toContain('already on that day');

  const ok = await set(owner, nairobi(-1), 'Forgot to check out yesterday');
  expect(ok.ok(), await ok.text()).toBeTruthy();
  expect(await day(request, id)).toBe(nairobi(-1));
  const moved = await sql<{ p: string; e: string }>(request,
    `select (select to_char(min(paid_at) at time zone 'Africa/Nairobi', 'YYYY-MM-DD') from payments where sale_id = '${id}' and kind = 'sale') p,
            (select to_char(min(created_at) at time zone 'Africa/Nairobi', 'YYYY-MM-DD') from staff_earnings where sale_id = '${id}') e`);
  expect(moved[0].p).toBe(nairobi(-1));
  expect(moved[0].e).toBe(nairobi(-1));

  // it now counts in yesterday's sales, not today's
  const g = await call(request, owner, 'sale_date_get', { p_sale: id });
  const info = await g.json();
  expect(info.can_change).toBe(true);
  expect(info.history).toHaveLength(1);
  expect(info.history[0].reason).toBe('Forgot to check out yesterday');
  // and it can be put back
  expect((await set(owner, nairobi(0), 'Moved by mistake')).ok()).toBeTruthy();
  expect(await day(request, id)).toBe(nairobi(0));
});

test('only the owner, or staff the owner allows; the owner is told when staff do it', async ({ request }) => {
  const owner = await token(request, 'owner');
  const stylist = await token(request, 'stylist');
  const reception = await token(request, 'receptionist');
  const w = await staffId(request, 'Wanjiku Kamau');
  const guest = `Allow ${tag()}`;
  const id = await sale(request, guest, stylist);
  const set = (tok: string, date: string, reason: string) => call(request, tok, 'sale_date_set', { p_sale: id, p_date: date, p_reason: reason });

  // by default nobody but the owner
  expect((await (await call(request, stylist, 'sale_date_get', { p_sale: id })).json()).can_change).toBe(false);
  expect(await (await set(stylist, nairobi(-1), 'x')).text()).toContain('Only the owner');
  // only the owner can hand out the right
  expect(await (await call(request, reception, 'backdate_set', { p_staff: w, p_allowed: true })).text()).toContain('Only the owner');
  expect(await (await call(request, stylist, 'backdate_list', {})).text()).toContain('Only the owner');

  expect((await call(request, owner, 'backdate_set', { p_staff: w, p_allowed: true })).ok()).toBeTruthy();
  expect(await (await call(request, owner, 'backdate_list', {})).json()).toContain(w);
  const n = await sql<{ n: number }>(request, `select count(*)::int n from notifications where staff_id = '${w}' and title = 'You can now change sale dates'`);
  expect(n[0].n).toBeGreaterThan(0);

  const ok = await set(stylist, nairobi(-1), 'Entered the next day');
  expect(ok.ok(), await ok.text()).toBeTruthy();
  expect(await day(request, id)).toBe(nairobi(-1));
  const note = await sql<{ body: string }>(request, `select n.body from notifications n join staff s on s.id = n.staff_id where 'owner' = any(s.roles) and n.title = 'Sale date changed' and n.body like '%${guest}%'`);
  expect(note[0]?.body ?? '').toContain('Entered the next day');

  // taking the right away stops it again
  expect((await call(request, owner, 'backdate_set', { p_staff: w, p_allowed: false })).ok()).toBeTruthy();
  expect(await (await set(stylist, nairobi(-2), 'x')).text()).toContain('Only the owner');
});

test('on the screens: owner allows a stylist, then moves a sale from its receipt', async ({ page, request }) => {
  const stylist = await token(request, 'stylist');
  const guest = `Screen ${tag()}`;
  const id = await sale(request, guest, stylist);
  await loginAs(page, request, 'owner');

  // the owner's switch on the person
  await page.goto('/staff-list');
  const v = view(page);
  await v.getByTestId('team-row').filter({ hasText: 'Wanjiku Kamau' }).click();
  await expect(modal(page).getByTestId('backdate-box')).toBeVisible();
  await modal(page).getByTestId('backdate-toggle').click();
  await expect(page.locator('ion-toast').filter({ hasText: 'Allowed to change sale dates' }).last()).toBeVisible();
  await modal(page).getByRole('button', { name: 'Close' }).click();

  // from the receipt
  await page.goto('/receipts');
  await v.getByTestId('receipt-search').locator('input').fill(guest);
  await v.getByTestId('receipt-row').first().click();
  const sheet = modal(page);
  await sheet.getByTestId('receipt-change-date').click();
  const dlg = page.locator('ion-modal.show-modal').last();
  await dlg.getByTestId('sd-save').click();
  await expect(dlg.getByTestId('sd-error')).toContainText('reason');
  await dlg.getByTestId('sd-reason').fill('Checked out next morning');
  await dlg.getByTestId('sd-save').click();
  await expect(page.locator('ion-toast').filter({ hasText: 'Sale moved' }).last()).toBeVisible();
  expect(await day(request, id)).toBe(nairobi(-1));

  // switch it off again so later tests start clean
  const owner = await token(request, 'owner');
  await call(request, owner, 'backdate_set', { p_staff: await staffId(request, 'Wanjiku Kamau'), p_allowed: false });
});

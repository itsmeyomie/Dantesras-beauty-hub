import { APIRequestContext, expect, test } from '@playwright/test';
import { STAFF, loginAs, ownerApi, view } from './helpers';

// Staff can be marked off: the stylist marks herself, the owner marks anyone; the team board shows Off,
// the front desk cannot assign an off stylist, clients cannot pick her, the owner is alerted.

const API = 'http://localhost:54329/rest/v1';
const SQL = 'http://localhost:54329/console/sql';
const H = { Prefer: 'return=representation' };
const kenyaDay = (plus = 0) => new Date(Date.now() + plus * 86400000).toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });
async function sql<T = Record<string, unknown>>(request: APIRequestContext, q: string): Promise<T[]> {
  const b = await (await request.post(SQL, { data: { sql: q } })).json();
  if (b.error || b.message) throw new Error(b.error ?? b.message);
  return b.rows as T[];
}
async function token(request: APIRequestContext, role: keyof typeof STAFF) {
  return (await (await request.post(`${API}/rpc/staff_login`, { data: { p_email: STAFF[role], p_password: 'test1234' } })).json()).token as string;
}
async function newStylist(request: APIRequestContext, name: string) {
  const r = await (await ownerApi(request)).post(`${API}/staff?select=id`, { headers: H, data: { name, roles: ['stylist'], active: true } });
  return (await r.json())[0].id as string;
}
const call = (request: APIRequestContext, tok: string, fn: string, data: unknown) =>
  request.post(`${API}/rpc/${fn}`, { headers: { 'x-staff-token': tok }, data });

test.beforeEach(async ({ request }) => {
  await sql(request, `delete from staff_off`);
});
test.afterAll(async ({ request }) => {
  await sql(request, `delete from staff_off`);
});

test('a stylist marks herself off from My profile; the owner is alerted; she can remove it', async ({ page, request }) => {
  const tomorrow = kenyaDay(1), after = kenyaDay(2);
  await loginAs(page, request, 'stylist');
  await page.goto('/me');
  const v = view(page);
  await expect(v.getByTestId('time-off')).toBeVisible();
  await v.getByTestId('off-save').click();
  await expect(v.getByTestId('off-error')).toContainText('first day');
  await v.getByTestId('off-from').fill(tomorrow);
  await v.getByTestId('off-to').fill(after);
  await v.getByTestId('off-note').fill('Family event');
  await v.getByTestId('off-save').click();
  await expect(v.getByTestId('off-row')).toHaveCount(1);
  await expect(v.getByTestId('off-row')).toContainText('Family event');
  const n = await sql<{ title: string; body: string }>(request, `select n.title, n.body from notifications n join staff s on s.id = n.staff_id where 'owner' = any(s.roles) and n.title like 'Wanjiku Kamau is off%' order by n.created_at desc limit 1`);
  expect(n[0]?.body ?? '').toContain('Family event');
  await v.getByTestId('off-remove').click();
  await expect(v.getByTestId('off-row')).toHaveCount(0);
});

test('team board shows Off; the front desk cannot assign her on that day', async ({ page, request }) => {
  const tag = Date.now().toString(36).slice(-5);
  const off = await newStylist(request, `Offday ${tag} Stylist`);
  const free = await newStylist(request, `Working ${tag} Stylist`);
  const otok = await token(request, 'owner');
  const r = await call(request, otok, 'staff_off_set', { p_staff: off, p_from: kenyaDay(0), p_to: kenyaDay(1), p_note: 'Sick' });
  expect(r.ok(), await r.text()).toBeTruthy();
  const guest = `Needs Stylist ${tag}`;
  const api = await ownerApi(request);
  await api.post(`${API}/bookings`, { headers: H, data: { channel: 'salon', duration_min: 60, status: 'booked', scheduled_at: new Date(Date.now() + 20 * 60000).toISOString(), guest_name: guest } });

  await loginAs(page, request, 'receptionist');
  await page.goto('/desk');
  const v = view(page);
  const board = v.getByTestId('team-board');
  await expect(board.getByTestId(`team-${off}`)).toHaveAttribute('data-state', 'off');
  await expect(board.getByTestId(`team-${free}`)).toHaveAttribute('data-state', 'free');
  await expect(board.getByTestId('team-off')).toBeVisible();
  await v.locator('.p-card.p-row').filter({ hasText: guest }).getByRole('button', { name: 'Assign' }).click();
  const sheet = page.getByTestId('assign-sheet');
  await expect(sheet.getByTestId(`assign-${off}`)).toHaveAttribute('data-state', 'off');
  await expect(sheet.getByTestId(`assign-${off}`)).toBeDisabled();
  await expect(sheet.getByTestId(`assign-${free}`)).toBeEnabled();
  await expect(sheet.getByTestId(`assign-${off}`)).toContainText('Off');
});

test('clients cannot pick a stylist on her days off; the day after she is free again', async ({ request }) => {
  const tag = Date.now().toString(36).slice(-5);
  const off = await newStylist(request, `Clientoff ${tag} Stylist`);
  const otok = await token(request, 'owner');
  const day = kenyaDay(3);
  await call(request, otok, 'staff_off_set', { p_staff: off, p_from: day, p_to: day, p_note: null });
  const at = async (d: string) => (await (await request.post(`${API}/rpc/portal_stylists_at`, { data: { p_date: d, p_time: '11:00' } })).json()) as { id: string; free: boolean; off: boolean }[];
  const mine = (await at(day)).find((s) => s.id === off)!;
  expect(mine.off).toBe(true);
  expect(mine.free).toBe(false);
  const next = (await at(kenyaDay(4))).find((s) => s.id === off)!;
  expect(next.off).toBe(false);
  expect(next.free).toBe(true);
});

test('owner marks someone else off from the Team screen; bookings on those days are counted', async ({ page, request }) => {
  const tag = Date.now().toString(36).slice(-5);
  const name = `Teamoff ${tag} Stylist`;
  const id = await newStylist(request, name);
  const api = await ownerApi(request);
  const day = kenyaDay(2);
  const [b] = await (await api.post(`${API}/bookings`, { headers: H, data: { channel: 'salon', duration_min: 60, status: 'booked', scheduled_at: new Date(`${day}T10:00:00+03:00`).toISOString(), guest_name: `Moveme ${tag}` } })).json();
  await api.post(`${API}/booking_staff`, { data: { booking_id: b.id, staff_id: id, part: 'main' } });

  await loginAs(page, request, 'owner');
  await page.goto('/staff-list');
  const v = view(page);
  await v.getByTestId('team-row').filter({ hasText: name }).click();
  const box = page.locator('ion-modal.show-modal').getByTestId('time-off');
  await box.getByTestId('off-from').fill(day);
  await box.getByTestId('off-note').fill('Leave');
  await box.getByTestId('off-save').click();
  await expect(box.getByTestId('off-row')).toHaveCount(1);
  await expect(page.locator('ion-toast').filter({ hasText: '1 booking' }).last()).toBeVisible();
});

test('rules: only yourself (unless owner / manager), not in the past, no overlap', async ({ request }) => {
  const stylist = await token(request, 'stylist');
  const owner = await token(request, 'owner');
  const api = await ownerApi(request);
  const esther = (await (await api.get(`${API}/staff?select=id&name=eq.Esther%20Muthoni`)).json())[0].id as string;
  const me = (await (await api.get(`${API}/staff?select=id&name=eq.Wanjiku%20Kamau`)).json())[0].id as string;

  expect(await (await call(request, stylist, 'staff_off_set', { p_staff: esther, p_from: kenyaDay(1), p_to: kenyaDay(1) })).text()).toContain('only mark yourself');
  expect(await (await call(request, stylist, 'staff_off_set', { p_staff: me, p_from: kenyaDay(-1), p_to: kenyaDay(1) })).text()).toContain('today or a later date');
  expect(await (await call(request, stylist, 'staff_off_set', { p_staff: me, p_from: kenyaDay(3), p_to: kenyaDay(2) })).text()).toContain('cannot be before');
  expect((await call(request, stylist, 'staff_off_set', { p_staff: me, p_from: kenyaDay(1), p_to: kenyaDay(2) })).ok()).toBeTruthy();
  expect(await (await call(request, stylist, 'staff_off_set', { p_staff: me, p_from: kenyaDay(2), p_to: kenyaDay(3) })).text()).toContain('Already marked off');
  // the owner can mark anyone; a stylist cannot remove someone else's day off
  const mark = await call(request, owner, 'staff_off_set', { p_staff: esther, p_from: kenyaDay(5), p_to: kenyaDay(5) });
  expect(mark.ok()).toBeTruthy();
  const id = (await mark.json()).id as string;
  expect(await (await call(request, stylist, 'staff_off_remove', { p_id: id })).text()).toContain('your own');
  expect((await call(request, owner, 'staff_off_remove', { p_id: id })).ok()).toBeTruthy();
});

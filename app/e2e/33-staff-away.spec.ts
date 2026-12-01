import { APIRequestContext, expect, test } from '@playwright/test';
import { STAFF, loginAs, ownerApi, view } from './helpers';

// Away for a few hours, emergencies, and Back to work (also for days off).
// The team board shows Away, the front desk can't assign her in that time, clients can't book her, the owner is told.

const API = 'http://localhost:54329/rest/v1';
const SQL = 'http://localhost:54329/console/sql';
const H = { Prefer: 'return=representation' };
async function sql<T = Record<string, unknown>>(request: APIRequestContext, q: string): Promise<T[]> {
  const b = await (await request.post(SQL, { data: { sql: q } })).json();
  if (b.error || b.message) throw new Error(b.error ?? b.message);
  return b.rows as T[];
}
async function token(request: APIRequestContext, role: keyof typeof STAFF) {
  return (await (await request.post(`${API}/rpc/staff_login`, { data: { p_email: STAFF[role], p_password: 'test1234' } })).json()).token as string;
}
const call = (request: APIRequestContext, tok: string, fn: string, data: unknown) =>
  request.post(`${API}/rpc/${fn}`, { headers: { 'x-staff-token': tok }, data });
async function newStylist(request: APIRequestContext, name: string) {
  const r = await (await ownerApi(request)).post(`${API}/staff?select=id`, { headers: H, data: { name, roles: ['stylist'], active: true } });
  return (await r.json())[0].id as string;
}
/** if a client is still in her chair the app asks first – answer it */
async function goAnyway(page: import('@playwright/test').Page) {
  const btn = page.locator('ion-alert').getByRole('button', { name: 'Go away anyway' });
  try { await btn.waitFor({ timeout: 1500 }); await btn.click(); } catch { /* no client in the chair */ }
}
const inH = (h: number) => new Date(Date.now() + h * 3600000).toISOString();
const tag = () => Date.now().toString(36).slice(-5);

test.beforeEach(async ({ request }) => {
  await sql(request, `delete from staff_away; delete from staff_off`);
});
test.afterAll(async ({ request }) => {
  await sql(request, `delete from staff_away; delete from staff_off`);
});

test('team board shows Away; the desk cannot assign her in that time; Back to work frees her and tells the owner', async ({ page, request }) => {
  const t = tag();
  const away = await newStylist(request, `Away ${t} Stylist`);
  const free = await newStylist(request, `Here ${t} Stylist`);
  const otok = await token(request, 'owner');
  const r = await call(request, otok, 'staff_away_set', { p_staff: away, p_from: null, p_until: inH(2), p_note: 'Bank', p_emergency: false });
  expect(r.ok(), await r.text()).toBeTruthy();
  const guest = `Needs ${t}`;
  await (await ownerApi(request)).post(`${API}/bookings`, { headers: H, data: { channel: 'salon', duration_min: 60, status: 'booked', scheduled_at: inH(0.4), guest_name: guest } });

  await loginAs(page, request, 'receptionist');
  await page.goto('/desk');
  const v = view(page);
  const board = v.getByTestId('team-board');
  await expect(board.getByTestId(`team-${away}`)).toHaveAttribute('data-state', 'away');
  await expect(board.getByTestId(`team-${free}`)).toHaveAttribute('data-state', 'free');
  await expect(board.getByTestId('team-away')).toBeVisible();
  await board.getByTestId(`team-${away}`).click();
  await expect(board.getByTestId('team-day')).toContainText('Away until');
  await v.locator('.p-card.p-row').filter({ hasText: guest }).getByRole('button', { name: 'Assign' }).click();
  const sheet = page.getByTestId('assign-sheet');
  await expect(sheet.getByTestId(`assign-${away}`)).toBeDisabled();
  await expect(sheet.getByTestId(`assign-${free}`)).toBeEnabled();

  // clients: not bookable in the window, bookable after it
  const dayOf = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });
  const timeOf = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' });
  const at = async (ms: number) => ((await (await request.post(`${API}/rpc/portal_stylists_at`, { data: { p_date: dayOf(ms), p_time: timeOf(ms) } })).json()) as { id: string; free: boolean; away: boolean }[]).find((s) => s.id === away)!;
  const inside = await at(Date.now() + 3600000);
  expect(inside.away).toBe(true);
  expect(inside.free).toBe(false);
  const later = await at(Date.now() + 6 * 3600000);
  expect(later.away).toBe(false);

  // back to work: she is free again; the owner is told
  const id = (await sql<{ id: string }>(request, `select id from staff_away where staff_id = '${away}'`))[0].id;
  const back = await call(request, await token(request, 'receptionist'), 'staff_away_back', { p_id: id });
  expect(await back.text()).toContain('only change your own');   // reception cannot end it for her
  expect((await call(request, otok, 'staff_away_back', { p_id: id })).ok()).toBeTruthy();
  // the manager (also in charge of the team) was told she is back
  const n2 = await sql<{ title: string }>(request, `select n.title from notifications n join staff s on s.id = n.staff_id where 'manager' = any(s.roles) and n.title like 'Away ${t} Stylist is back%'`);
  expect(n2.length).toBeGreaterThan(0);
  expect((await at(Date.now() + 3600000)).free).toBe(true);
});

test('a stylist uses Away and Emergency from My profile; Back to work ends them', async ({ page, request }) => {
  await loginAs(page, request, 'stylist');
  await page.goto('/me');
  const v = view(page);
  const box = v.getByTestId('time-off');
  await box.getByTestId('away-save').click();
  await expect(box.getByTestId('away-error')).toContainText('back');
  const to = new Date(Date.now() + 2 * 3600000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' });
  await box.getByTestId('away-to').fill(to);
  await box.getByTestId('away-note').fill('Bank');
  await box.getByTestId('away-save').click();
  await goAnyway(page);
  await expect(box.getByTestId('away-row')).toHaveCount(1);
  await expect(box.getByTestId('away-row')).toContainText('Bank');
  const n = await sql<{ body: string }>(request, `select n.body from notifications n join staff s on s.id = n.staff_id where 'owner' = any(s.roles) and n.title like 'Wanjiku Kamau is away%' order by n.created_at desc limit 1`);
  expect(n[0]?.body ?? '').toContain('Bank');
  await box.getByTestId('away-back').click();
  await expect(box.getByTestId('away-row')).toHaveCount(0);

  // emergency: one tap and a confirmation
  await box.getByTestId('away-emergency').click();
  await page.locator('ion-alert').getByRole('button', { name: 'Yes, leaving' }).click();
  await goAnyway(page);
  await expect(box.getByTestId('away-row')).toContainText('emergency');
  const e = await sql<{ title: string }>(request, `select n.title from notifications n join staff s on s.id = n.staff_id where 'owner' = any(s.roles) and n.title like 'Wanjiku Kamau left%'`);
  expect(e.length).toBeGreaterThan(0);
  await box.getByTestId('away-back').click();
  await expect(box.getByTestId('away-row')).toHaveCount(0);
});

test('a client left in the chair is flagged; bookings in the time are counted', async ({ request }) => {
  const t = tag();
  const w = (await (await (await ownerApi(request)).get(`${API}/staff?select=id&name=eq.Wanjiku%20Kamau`)).json())[0].id as string;
  const api = await ownerApi(request);
  const stylist = await token(request, 'stylist');
  const [seated] = await (await api.post(`${API}/bookings`, { headers: H, data: { channel: 'salon', duration_min: 120, status: 'in_progress', scheduled_at: inH(-0.2), started_at: inH(-0.2), guest_name: `Seated ${t}` } })).json();
  await api.post(`${API}/booking_staff`, { data: { booking_id: seated.id, staff_id: w, part: 'main' } });
  const [later] = await (await api.post(`${API}/bookings`, { headers: H, data: { channel: 'salon', duration_min: 60, status: 'booked', scheduled_at: inH(1), guest_name: `Later ${t}` } })).json();
  await api.post(`${API}/booking_staff`, { data: { booking_id: later.id, staff_id: w, part: 'main' } });

  const chk = await (await call(request, stylist, 'staff_away_check', { p_staff: w })).json();
  expect(JSON.stringify(chk.in_chair)).toContain(`Seated ${t}`);
  const r = await (await call(request, stylist, 'staff_away_set', { p_staff: w, p_from: null, p_until: inH(3), p_note: null, p_emergency: false })).json();
  expect(r.bookings).toBeGreaterThanOrEqual(1);
  expect(r.in_chair).toBeGreaterThanOrEqual(1);
  const n = await sql<{ body: string }>(request, `select n.body from notifications n join staff s on s.id = n.staff_id where 'owner' = any(s.roles) and n.title like 'Wanjiku Kamau is away%' order by n.created_at desc limit 1`);
  expect(n[0].body).toContain('still in the chair');
  expect(n[0].body).toContain('to move');
});

test('days off: Back to work from today keeps the past days; change the last day; cancelling tells the owner', async ({ request }) => {
  const t = tag();
  const id = await newStylist(request, `Offback ${t} Stylist`);
  const otok = await token(request, 'owner');
  const day = (p: number) => new Date(Date.now() + p * 86400000).toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });
  // started yesterday is not allowed through the app; create it directly, as an earlier-marked range would be
  await sql(request, `insert into staff_off(staff_id, from_date, to_date, note) values ('${id}', '${day(-2)}', '${day(2)}', 'Leave')`);
  const o = (await sql<{ id: string }>(request, `select id from staff_off where staff_id = '${id}'`))[0].id;
  expect((await call(request, otok, 'staff_off_back', { p_id: o })).ok()).toBeTruthy();
  const row = (await sql<{ to_date: string }>(request, `select to_date::text from staff_off where id = '${o}'`))[0];
  expect(row.to_date).toBe(day(-1)); // the days already passed stay on record
  const back = await sql<{ title: string }>(request, `select n.title from notifications n join staff s on s.id = n.staff_id where 'manager' = any(s.roles) and n.title like 'Offback ${t} Stylist is back%'`);
  expect(back.length).toBeGreaterThan(0);

  // a coming day off: change the last day, then cancel it
  const set = await call(request, otok, 'staff_off_set', { p_staff: id, p_from: day(3), p_to: day(4), p_note: null });
  const id2 = (await set.json()).id as string;
  expect((await call(request, otok, 'staff_off_update', { p_id: id2, p_to: day(6), p_note: null })).ok()).toBeTruthy();
  expect((await sql<{ to_date: string }>(request, `select to_date::text from staff_off where id = '${id2}'`))[0].to_date).toBe(day(6));
  expect((await call(request, otok, 'staff_off_remove', { p_id: id2 })).ok()).toBeTruthy();
  const gone = await sql<{ title: string }>(request, `select n.title from notifications n join staff s on s.id = n.staff_id where 'manager' = any(s.roles) and n.title like 'Offback ${t} Stylist – day off cancelled%'`);
  expect(gone.length).toBeGreaterThan(0);
});

test('rules for Away: only yourself, in the future, back after leaving, no overlap', async ({ request }) => {
  const stylist = await token(request, 'stylist');
  const api = await ownerApi(request);
  const esther = (await (await api.get(`${API}/staff?select=id&name=eq.Esther%20Muthoni`)).json())[0].id as string;
  const me = (await (await api.get(`${API}/staff?select=id&name=eq.Wanjiku%20Kamau`)).json())[0].id as string;
  expect(await (await call(request, stylist, 'staff_away_set', { p_staff: esther, p_from: null, p_until: inH(1), p_note: null, p_emergency: false })).text()).toContain('only mark yourself');
  expect(await (await call(request, stylist, 'staff_away_set', { p_staff: me, p_from: inH(2), p_until: inH(1), p_note: null, p_emergency: false })).text()).toContain('after the time you leave');
  expect(await (await call(request, stylist, 'staff_away_set', { p_staff: me, p_from: inH(-3), p_until: inH(1), p_note: null, p_emergency: false })).text()).toContain('now or a later time');
  expect(await (await call(request, stylist, 'staff_away_set', { p_staff: me, p_from: null, p_until: inH(72), p_note: null, p_emergency: false })).text()).toContain('Day off');
  expect((await call(request, stylist, 'staff_away_set', { p_staff: me, p_from: null, p_until: inH(2), p_note: null, p_emergency: false })).ok()).toBeTruthy();
  expect(await (await call(request, stylist, 'staff_away_set', { p_staff: me, p_from: inH(1), p_until: inH(3), p_note: null, p_emergency: false })).text()).toContain('Already marked away');
});

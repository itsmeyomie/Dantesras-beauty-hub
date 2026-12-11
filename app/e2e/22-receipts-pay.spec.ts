import { APIRequestContext, Page, expect, test } from '@playwright/test';
import { STAFF, fill, loginAs, ownerApi, toast, view } from './helpers';

// Receipts for every sale (PDF, WhatsApp, print) and the staff pay breakdown:
// every job behind the commission total, paying any amount, owner changes with a reason.

const API = 'http://localhost:54329/rest/v1';
const H = { Prefer: 'return=representation' };

async function token(request: APIRequestContext, role: keyof typeof STAFF) {
  return (await (await request.post(`${API}/rpc/staff_login`, { data: { p_email: STAFF[role], p_password: 'test1234' } })).json()).token as string;
}
async function rpc(request: APIRequestContext, role: keyof typeof STAFF, fn: string, data: unknown) {
  return request.post(`${API}/rpc/${fn}`, { headers: { 'x-staff-token': await token(request, role) }, data });
}
async function people(request: APIRequestContext) {
  const rows = await (await (await ownerApi(request)).get(`${API}/staff?select=id,name&name=in.(Faith Wambui,Wanjiku Kamau)`)).json() as { id: string; name: string }[];
  return { wanjiku: rows.find((s) => s.name === 'Wanjiku Kamau')!.id, faith: rows.find((s) => s.name === 'Faith Wambui')!.id };
}
/** a service 1,800 with amounts: salon 200, finisher 200, main stylist 700 */
async function service(request: APIRequestContext) {
  const api = await ownerApi(request);
  const cat = (await (await api.get(`${API}/service_categories?select=id&name=eq.Adult%20Hair`)).json())[0].id;
  const name = `Knotless R${Date.now().toString(36).slice(-4)}`;
  const [svc] = await (await api.post(`${API}/services?select=id`, { headers: H,
    data: { category_id: cat, name, price: 1800, salon_fee: 200, finisher_fee: 200, stylist_fee: 700 } })).json();
  return { id: svc.id as string, name, price: 1800 };
}
/** an in-progress booking: Wanjiku main stylist, Faith finisher */
async function job(request: APIRequestContext, guest: string) {
  const api = await ownerApi(request);
  const svc = await service(request);
  const { wanjiku, faith } = await people(request);
  const r = await api.post(`${API}/bookings`, { headers: H, data: { channel: 'salon', duration_min: 60, status: 'in_progress', scheduled_at: new Date().toISOString(), guest_name: guest } });
  const id = (await r.json())[0].id as string;
  await api.post(`${API}/booking_services`, { data: { booking_id: id, service_id: svc.id, name: svc.name, price: svc.price } });
  await api.post(`${API}/booking_staff`, { data: { booking_id: id, staff_id: wanjiku, part: 'main' } });
  await api.post(`${API}/booking_staff`, { data: { booking_id: id, staff_id: faith, part: 'finisher' } });
  return { id, svc, wanjiku, faith };
}
async function checkoutInApp(page: Page, bookingId: string, amount: string) {
  await page.goto(`/checkout?booking=${bookingId}`);
  const v = view(page);
  await fill(v.locator('app-payment-entry').first(), 'Amount', amount);
  await v.locator('ion-button').filter({ hasText: 'Complete sale' }).click();
  await expect(v.getByText('Sale recorded')).toBeVisible();
}
async function unpaidOf(request: APIRequestContext, staffId: string) {
  const r = await (await (await ownerApi(request)).get(`${API}/v_staff_balances?select=unpaid,earned_total&staff_id=eq.${staffId}`)).json();
  return { unpaid: Number(r[0].unpaid), earned: Number(r[0].earned_total) };
}
const ksh = (n: number) => 'KSh ' + n.toLocaleString('en-KE');

test('after checkout: a numbered receipt with PDF, WhatsApp and Print – no commission, no phone number', async ({ page, request }) => {
  const guest = `Receipt ${Date.now().toString(36).slice(-5)}`;
  const { id, svc } = await job(request, guest);
  await loginAs(page, request, 'owner');
  await checkoutInApp(page, id, '1800');
  await view(page).getByTestId('co-receipt').click();
  const r = page.getByTestId('receipt');
  await expect(r).toBeVisible();
  await expect(page.getByTestId('receipt-no')).toHaveText(/No\. DBH-\d{6}/);
  await expect(page.getByTestId('receipt-client')).toHaveText(guest);
  await expect(r.getByTestId('receipt-item')).toContainText(svc.name);
  await expect(page.getByTestId('receipt-total')).toHaveText('KSh 1,800');
  await expect(page.getByTestId('receipt-paid')).toHaveText('KSh 1,800');
  await expect(page.getByTestId('receipt-served')).toHaveText('Wanjiku Kamau, Faith Wambui (finisher)');
  await expect(r).not.toContainText(/commission|salon fee|KSh 700/i);

  // PDF downloads
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByTestId('receipt-pdf').click()]);
  expect(pdf.suggestedFilename()).toMatch(/^Receipt-DBH-\d{6}\.pdf$/);
  const head = (await (await import('node:fs')).promises.readFile((await pdf.path())!)).subarray(0, 5).toString();
  expect(head).toBe('%PDF-');

  // Print opens the print window of a receipt page
  const printed = page.waitForFunction(() => [...document.querySelectorAll('iframe')].some((f) => (f.contentDocument?.body?.innerText ?? '').includes('No. DBH-')));
  await page.getByTestId('receipt-print').click();
  await printed;

  // WhatsApp on a computer: PDF saved, WhatsApp opened with the message
  await page.context().route(/(wa.me|whatsapp.com)/, (r) => r.fulfill({ body: 'WhatsApp' }));
  const [popup] = await Promise.all([
    page.context().waitForEvent('page'),
    page.getByTestId('receipt-whatsapp').click(),
  ]);
  expect(decodeURIComponent(popup.url().replaceAll('+', ' '))).toContain('receipt DBH-');
  await popup.close();
});

test('every staff member finds a receipt on Receipts (old sales are numbered too)', async ({ page, request }) => {
  const api = await ownerApi(request);
  const missing = await (await api.get(`${API}/sales?select=id&receipt_no=is.null`)).json();
  expect(missing).toHaveLength(0);
  const nos = (await (await api.get(`${API}/sales?select=receipt_no&order=receipt_no`)).json() as { receipt_no: number }[]).map((s) => s.receipt_no);
  expect(new Set(nos).size).toBe(nos.length);

  const guest = `Find ${Date.now().toString(36).slice(-5)}`;
  const { id } = await job(request, guest);
  await loginAs(page, request, 'owner');
  await checkoutInApp(page, id, '1800');

  // the receptionist (no Team, no pay screens) opens it
  const ctx = await page.context().browser()!.newContext({ ...test.info().project.use });
  page = await ctx.newPage();
  await loginAs(page, request, 'receptionist');
  await page.goto('/receipts');
  await page.locator('[data-testid="receipt-search"] input').fill(guest);
  const row = view(page).getByTestId('receipt-row').filter({ hasText: guest });
  await expect(row).toBeVisible();
  await expect(row).toContainText('KSh 1,800');
  await row.click();
  await expect(page.getByTestId('receipt-client')).toHaveText(guest);
  await expect(page.getByTestId('receipt-pdf')).toBeVisible();
  await expect(page.getByTestId('receipt-whatsapp')).toBeVisible();
  await expect(page.getByTestId('receipt-print')).toBeVisible();

  // search by receipt number
  const no = (await page.getByTestId('receipt-no').innerText()).replace(/^(Receipt|No\.) /, '');
  await page.getByTestId('receipt-close').click();
  await page.locator('[data-testid="receipt-search"] input').fill(no);
  await expect(view(page).getByTestId('receipt-row')).toHaveCount(1);
});

test('staff see each job behind their commission; paying part, then all, updates their screen live', async ({ page, browser, request }) => {
  const guest = `Pay ${Date.now().toString(36).slice(-5)}`;
  const { id, svc, wanjiku } = await job(request, guest);
  await loginAs(page, request, 'owner');
  await checkoutInApp(page, id, '1800');

  // Wanjiku's own phone: the job is on her list
  const ctx = await browser.newContext({ ...test.info().project.use });
  const her = await ctx.newPage();
  await loginAs(her, request, 'stylist');
  await her.goto('/my-earnings');
  const pb = view(her).getByTestId('pay-breakdown');
  const line = pb.getByTestId('pb-line').filter({ hasText: guest });
  await expect(line).toContainText(svc.name);
  await expect(line).toContainText('Main stylist');
  await expect(line).toContainText('shared with Faith Wambui');
  await expect(line.getByTestId('pb-line-amount')).toHaveText('KSh 700');
  await expect(line).not.toContainText('1,800'); // never the client's price
  const start = await unpaidOf(request, wanjiku);
  await expect(pb.getByTestId('pb-unpaid')).toHaveText(ksh(start.unpaid));
  await expect(pb.getByTestId('pb-earned')).toHaveText(ksh(start.earned));

  // owner pays all but 300
  await page.goto('/staff-list');
  await view(page).getByTestId('team-row').filter({ hasText: 'Wanjiku Kamau' }).click();
  const m = page.locator('ion-modal.show-modal').last();
  const owner = m.getByTestId('pay-breakdown');
  await expect(owner.getByTestId('pb-unpaid')).toHaveText(ksh(start.unpaid));
  await owner.getByTestId('pb-pay-amount').fill(String(start.unpaid - 300));
  await owner.getByTestId('pb-pay-save').click();
  await page.locator('ion-alert button').filter({ hasText: 'Pay' }).click();
  await toast(page, 'Payment recorded');
  await expect(owner.getByTestId('pb-unpaid')).toHaveText('KSh 300');

  // her screen follows by itself (no refresh)
  await expect(pb.getByTestId('pb-unpaid')).toHaveText('KSh 300', { timeout: 20_000 });
  await expect(pb.getByTestId('pb-earned')).toHaveText(ksh(start.earned)); // the running total never resets
  // paid oldest first: this newest job is part paid
  await expect(line).toContainText('Part paid');

  // owner pays the rest → 0 on her side
  await owner.getByTestId('pb-pay-amount').fill('300');
  await owner.getByTestId('pb-pay-save').click();
  await page.locator('ion-alert button').filter({ hasText: 'Pay' }).click();
  await expect(owner.getByTestId('pb-unpaid')).toHaveText('KSh 0');
  await expect(pb.getByTestId('pb-unpaid')).toHaveText('KSh 0', { timeout: 20_000 });
  await pb.getByTestId('pb-tab-unpaid').click();
  await expect(pb.getByText('Nothing unpaid')).toBeVisible();
  await pb.getByTestId('pb-tab-payments').click();
  const last = pb.getByTestId('pb-payment').first();
  await expect(last).toContainText('KSh 300');
  await last.locator('button').first().click();
  await expect(last.getByTestId('pb-covered')).toContainText(guest);

  // she was told
  const tk = await token(request, 'stylist');
  const notes = await (await request.post(`${API}/rpc/staff_notifications`, { data: { p_token: tk } })).json() as { title: string; body: string }[];
  expect(notes.map((n) => n.title)).toContain('You were paid');
  expect(notes.find((n) => n.title === 'You were paid')!.body).toContain('Still unpaid: KSh 0');
  expect(notes.some((n) => n.title === 'New commission' && n.body.includes('KSh 700') && n.body.includes(guest))).toBeTruthy();
  await ctx.close();
});

test('owner changes a job (with a reason); already paid → the difference goes on the next pay', async ({ page, browser, request }) => {
  const guest = `Adj ${Date.now().toString(36).slice(-5)}`;
  const { id, wanjiku } = await job(request, guest);
  await loginAs(page, request, 'owner');
  await checkoutInApp(page, id, '1800');
  // pay her everything first
  const before = await unpaidOf(request, wanjiku);
  if (before.unpaid > 0) await (await ownerApi(request)).post(`${API}/staff_payouts`, { data: { staff_id: wanjiku, kind: 'payout', amount: before.unpaid, method: 'cash' } });

  await page.goto('/staff-list');
  await view(page).getByTestId('team-row').filter({ hasText: 'Wanjiku Kamau' }).click();
  const owner = page.locator('ion-modal.show-modal').last().getByTestId('pay-breakdown');
  await expect(owner.getByTestId('pb-unpaid')).toHaveText('KSh 0');
  await owner.getByTestId('pb-tab-all').click();
  const line = owner.getByTestId('pb-line').filter({ hasText: guest });
  await expect(line).toContainText('Paid');
  await line.getByTestId('pb-change').click();
  await expect(line.getByTestId('pb-edit')).toContainText('difference goes onto the next pay');
  await line.getByTestId('pb-edit-amount').fill('900');
  await line.getByTestId('pb-edit-reason').fill('Extra long hair');
  await line.getByTestId('pb-edit-save').click();
  await toast(page, 'Amount changed');
  await expect(line.getByTestId('pb-line-amount')).toHaveText('KSh 900');
  await expect(line).toContainText('Changed KSh 700 → KSh 900 · Extra long hair');
  await expect(owner.getByTestId('pb-unpaid')).toHaveText('KSh 200'); // the extra 200 is on the next pay

  // a deduction
  await owner.getByTestId('pb-extra-open').click();
  await owner.getByTestId('pb-extra-sign').selectOption('-');
  await owner.getByTestId('pb-extra-amount').fill('50');
  await owner.getByTestId('pb-extra-reason').fill('Late');
  await owner.getByTestId('pb-extra-save').click();
  await toast(page, 'Deduction saved');
  await expect(owner.getByTestId('pb-unpaid')).toHaveText('KSh 150');

  // she sees the change and the reason
  const ctx = await browser.newContext({ ...test.info().project.use });
  const her = await ctx.newPage();
  await loginAs(her, request, 'stylist');
  await her.goto('/my-earnings');
  const pb = view(her).getByTestId('pay-breakdown');
  await expect(pb.getByTestId('pb-unpaid')).toHaveText('KSh 150');
  await expect(pb.getByTestId('pb-change')).toHaveCount(0); // staff cannot change amounts
  await expect(pb.getByTestId('pb-pay')).toHaveCount(0);
  await pb.getByTestId('pb-tab-all').click();
  await expect(pb.getByTestId('pb-line').filter({ hasText: guest })).toContainText('Extra long hair');
  await expect(pb.getByTestId('pb-line').filter({ hasText: 'Deduction' }).first()).toContainText('Late');
  await ctx.close();

  // kept forever: nobody can edit or delete a change
  const api = await ownerApi(request);
  const adj = await (await api.get(`${API}/staff_pay_adjustments?select=id&staff_id=eq.${wanjiku}`)).json();
  expect(adj.length).toBeGreaterThanOrEqual(2);
  const del = await request.delete(`${API}/staff_pay_adjustments?id=eq.${adj[0].id}`, { headers: { 'x-staff-token': await token(request, 'owner') } });
  expect(del.ok()).toBeFalsy();
});

test('only the owner changes pay; staff see only their own pay', async ({ request }) => {
  const { wanjiku, faith } = await people(request);
  const m = await rpc(request, 'manager', 'pay_adjust', { p: { staff_id: wanjiku, amount: 100, reason: 'try' } });
  expect(m.ok()).toBeFalsy();
  expect(await m.text()).toContain('Only the owner');
  const s = await rpc(request, 'stylist', 'pay_breakdown', { p_staff: faith });
  expect(s.ok()).toBeFalsy();
  expect(await s.text()).toContain('only see your own');
  const own = await rpc(request, 'stylist', 'pay_breakdown', { p_staff: wanjiku });
  expect(own.ok()).toBeTruthy();
  const noReason = await rpc(request, 'owner', 'pay_adjust', { p: { staff_id: wanjiku, amount: 100, reason: ' ' } });
  expect(await noReason.text()).toContain('reason');
  const anon = await request.post(`${API}/rpc/sale_receipt`, { data: { p_sale: '00000000-0000-0000-0000-000000000000' } });
  expect(anon.ok()).toBeFalsy();
});

test('Reports "Print / PDF" opens printing', async ({ page, request }) => {
  await loginAs(page, request, 'owner');
  await page.goto('/reports');
  await page.evaluate(() => { (window as unknown as { printed: number }).printed = 0; window.print = () => { (window as unknown as { printed: number }).printed++; }; });
  await view(page).locator('ion-button').filter({ hasText: 'Print / PDF' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
});

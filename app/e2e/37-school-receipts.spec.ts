import { APIRequestContext, expect, test } from '@playwright/test';
import { choose, fill, loginAs, modal, segment, toast, view, watchErrors } from './helpers';
import { newPhone, payPrompt, signIn } from './portal-helpers';

// School-fee receipts: Dantesras look (logo, courses paid for, balance remaining, QR code to the school page),
// for the client, the school desk, and each payment as it stood on the day.

const SQL = 'http://localhost:54329/console/sql';
async function sql(request: APIRequestContext, q: string) {
  const r = await request.post(SQL, { data: { sql: q } });
  const body = await r.json();
  if (body.error) throw new Error(body.error);
  return body.rows as Record<string, unknown>[];
}
const ksh = (n: number) => 'KSh ' + n.toLocaleString('en-KE');

test('a booking-fee receipt for the client and the school, then a cash payment receipt with both courses', async ({ page, request }) => {
  const errors = watchErrors(page);
  const name = `Receipt Student ${Date.now() % 100000}`;
  await signIn(page, newPhone(), name);
  await page.goto('/portal/school');
  await view(page).locator('[data-course="Hairdressing"]').getByTestId('course-pick').click();
  await view(page).locator('[data-course="Nail technology"]').getByTestId('course-pick').click();
  await view(page).getByTestId('book-open').click();
  const m = modal(page);
  await m.getByTestId('book-start').fill('2027-01-12');
  await m.getByTestId('book-terms-toggle').click();
  await m.getByTestId('book-agree').check();
  await m.getByTestId('book-send').click();
  await expect(m.getByText('Pay the booking fee')).toBeVisible();
  await payPrompt(page);
  await m.getByRole('button', { name: 'Done' }).click();

  const fees = await sql(request, `select coalesce(sum(i.booking_fee),0) as f from school_booking_items i join school_bookings b on b.id = i.booking_id where b.name = '${name}'`);
  const bookingFee = Number(fees[0].f);
  const courseFees = 21000 + 18000; // after 12.5% and 10% January offers

  // the client opens the receipt from the school page
  await page.goto('/portal/school');
  const mine = view(page).getByTestId('my-receipt');
  await expect(mine).toHaveCount(1);
  await mine.getByTestId('my-receipt-open').click();
  const r = page.locator('[data-testid="school-receipt"]');
  await expect(r).toBeVisible();
  await expect(r.getByTestId('srec-name')).toHaveText(name);
  await expect(r.getByTestId('srec-course')).toHaveCount(2);
  await expect(r.getByTestId('srec-offer').first()).toContainText('January intake');
  await expect(r.getByTestId('srec-amount')).toHaveText(ksh(bookingFee));
  await expect(r.getByTestId('srec-balance')).toHaveText(ksh(courseFees - bookingFee));
  await expect(r.locator('[data-testid="srec-qr"] img')).toBeVisible();
  await expect(r.locator('.top img')).toBeVisible(); // the logo
  const qrOk = await r.locator('[data-testid="srec-qr"] img').evaluate((i: HTMLImageElement) => i.naturalWidth > 50);
  expect(qrOk).toBe(true);
  // PDF downloads
  const dl = page.waitForEvent('download');
  await page.getByTestId('srec-pdf').click();
  expect((await dl).suggestedFilename()).toMatch(/^Receipt-SCH-\d+\.pdf$/);
  await page.getByTestId('srec-close').click();

  // the school sees the booking's receipt, accepts, then takes 5,000 cash on Hairdressing
  await loginAs(page, request, 'owner');
  await page.goto('/school?tab=bookings');
  const card = view(page).getByTestId('sb-card').filter({ hasText: name });
  await card.getByTestId('sb-receipts').click();
  const row = page.getByTestId('rec-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Booking fee');
  await row.getByTestId('rec-open').click();
  await expect(page.getByTestId('srec-balance')).toHaveText(ksh(courseFees - bookingFee));
  await page.getByTestId('srec-close').click();
  await page.getByTestId('rec-list-close').click();

  await card.getByTestId('sb-accept').click();
  await modal(page).getByTestId('sb-accept-save').click();
  await toast(page, /accepted|enrolled/i);
  await segment(view(page), 'Students');
  const rows = view(page).getByTestId('student-row').filter({ hasText: name });
  await rows.filter({ hasText: 'Hairdressing' }).click();
  const d = modal(page);
  await segment(d, 'Record payment');
  await choose(page, d.locator('app-payment-entry'), 'Method', 'Cash');
  await fill(d.locator('app-payment-entry'), 'Amount', '5000');
  await d.locator('ion-button').filter({ hasText: /^Record payment$/ }).click();
  await toast(page, 'Payment recorded');

  await d.getByTestId('student-receipts').click();
  const list = page.getByTestId('rec-row');
  await expect(list).toHaveCount(2); // the booking fee and the cash payment
  await list.filter({ hasText: 'Course fee' }).getByTestId('rec-open').click();
  const sr = page.locator('[data-testid="school-receipt"]');
  await expect(sr.getByTestId('srec-course')).toHaveCount(2); // both courses of the booking show
  await expect(sr.getByTestId('srec-amount')).toHaveText(ksh(5000));
  await expect(sr.getByTestId('srec-balance')).toHaveText(ksh(courseFees - bookingFee - 5000));
  await expect(sr.getByTestId('srec-no')).toContainText('SCH-');
  expect(errors).toEqual([]);
});

test('an old receipt keeps the balance it had that day', async ({ request }) => {
  const rows = await sql(request, `select school_receipt_json(p.id) as j from payments p where p.kind = 'school_fee' and p.student_id is not null order by p.paid_at limit 1`);
  const j = rows[0].j as { total_fee: number; total_paid: number; total_balance: number };
  expect(Number(j.total_fee) - Number(j.total_paid)).toBe(Number(j.total_balance));
});

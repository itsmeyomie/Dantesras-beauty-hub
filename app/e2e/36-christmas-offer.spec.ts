import { APIRequestContext, expect, Page, test } from '@playwright/test';
import { loginAs, modal, view, watchErrors } from './helpers';
import { newPhone, payPrompt, signIn } from './portal-helpers';

// Christmas mode (festive look until 2 Jan 2027) and the January school offer
// (Nails 10%, Hairdressing 12.5%, whole course fee; book AND pay the booking fee by the end of 20 Dec).

const SQL = 'http://localhost:54329/console/sql';
async function sql(request: APIRequestContext, q: string) {
  const r = await request.post(SQL, { data: { sql: q } });
  const body = await r.json();
  if (body.error) throw new Error(body.error);
  return body.rows as Record<string, unknown>[];
}

async function openBooking(page: Page, ...courses: string[]) {
  await page.goto('/portal/school');
  for (const c of courses) await view(page).locator(`[data-course="${c}"]`).getByTestId('course-pick').click();
  await view(page).getByTestId('book-open').click();
  return modal(page);
}

test('Christmas mode is on in the festive window and can be previewed off', async ({ page, request }) => {
  const errors = watchErrors(page);
  await loginAs(page, request, 'owner');
  await page.goto('/portal/school');
  await expect(page.locator('html')).toHaveClass(/xmas/);
  const bg = await page.evaluate(() => getComputedStyle(document.body, '::before').backgroundImage);
  expect(bg).toContain('radial-gradient'); // the falling snow layer
  await page.goto('/portal/school?xmas=0');
  await expect(page.locator('html')).not.toHaveClass(/xmas/);
  expect(errors).toEqual([]);
});

test('offer banner, tags, saving, owner label and pre-filled discount', async ({ page, request }) => {
  const errors = watchErrors(page);
  const name = `Offer Student ${Date.now() % 100000}`;
  await signIn(page, newPhone(), name);
  await page.goto('/portal/school');
  const banner = view(page).getByTestId('offer-banner');
  await expect(banner).toContainText('Hairdressing 12.5% off');
  await expect(banner).toContainText('Nail technology 10% off');
  await expect(banner).toContainText('20 December');
  await expect(banner).toContainText('January');
  await expect(view(page).locator('[data-course="Hairdressing"]').getByTestId('course-offer')).toHaveText('12.5% off');
  await expect(view(page).locator('[data-course="Nail technology"]').getByTestId('course-offer')).toHaveText('10% off');
  await expect(view(page).locator('[data-course="Make-up"]').getByTestId('course-offer')).toHaveCount(0);

  const m = await openBooking(page, 'Hairdressing', 'Nail technology');
  await expect(m.getByTestId('offer-hint')).toContainText('January');
  await m.getByTestId('book-start').fill('2027-01-12');
  await expect(m.getByTestId('offer-saving-amount')).toHaveText('KSh 5,000'); // 12.5% of 24,000 + 10% of 20,000
  await m.getByTestId('book-start').fill('2027-02-02');
  await expect(m.getByTestId('offer-saving')).toHaveCount(0);
  await m.getByTestId('book-start').fill('2027-01-12');
  await m.getByTestId('book-terms-toggle').click();
  await m.getByTestId('book-agree').check();
  await m.getByTestId('book-send').click();
  await expect(m.getByText('Pay the booking fee')).toBeVisible();
  await payPrompt(page);
  await m.locator('ion-button').filter({ hasText: 'Done' }).click();
  await m.getByRole('button', { name: 'Done' }).click();

  // the owner sees the offer and the discount is pre-filled
  await loginAs(page, request, 'owner');
  await page.goto('/school?tab=bookings');
  const card = view(page).getByTestId('sb-card').filter({ hasText: name });
  await expect(card.getByTestId('sb-offer')).toContainText('January intake');
  await expect(card.getByTestId('sb-offer')).toContainText('12.5% off Hairdressing');
  await card.getByTestId('sb-accept').click();
  const a = modal(page);
  const hair = a.locator('[data-testid="sb-item"][data-course="Hairdressing"]');
  const nails = a.locator('[data-testid="sb-item"][data-course="Nail technology"]');
  await expect(hair.locator('ion-input').filter({ hasText: 'Discount' }).locator('input')).toHaveValue('12.5');
  await expect(nails.locator('ion-input').filter({ hasText: 'Discount' }).locator('input')).toHaveValue('10');
  await expect(hair.getByTestId('sb-new-total')).toHaveText('KSh 21,000');
  await expect(nails.getByTestId('sb-new-total')).toHaveText('KSh 18,000');
  expect(errors).toEqual([]);
});

test('after the cut-off the offer disappears, and a booking paid late loses it', async ({ page, request }) => {
  const errors = watchErrors(page);
  const name = `Late Student ${Date.now() % 100000}`;
  await signIn(page, newPhone(), name);
  // book while the offer is open, but do not pay yet
  const m = await openBooking(page, 'Hairdressing');
  await m.getByTestId('book-start').fill('2027-01-19');
  await expect(m.getByTestId('offer-saving')).toBeVisible();
  await m.getByTestId('book-terms-toggle').click();
  await m.getByTestId('book-agree').check();
  await m.getByTestId('book-send').click();
  await expect(m.getByText('Pay the booking fee')).toBeVisible();
  await m.getByRole('button', { name: 'Close' }).click();
  try {
    // the cut-off passes before the fee is paid
    await sql(request, `update school_offers set book_until = now() - interval '1 hour' where name = 'January intake'`);
    await page.goto('/portal/school');
    await expect(view(page).getByTestId('offer-banner')).toHaveCount(0);
    const card = view(page).getByTestId('school-booking').filter({ hasText: 'Hairdressing' }).first();
    await card.getByTestId('book-pay').click();
    await modal(page).getByLabel('M-Pesa phone number').fill('0712345678');
    await payPrompt(page);
    await modal(page).locator('ion-button').filter({ hasText: 'Done' }).click();
    const rows = await sql(request, `select i.offer_pct from school_booking_items i join school_bookings b on b.id = i.booking_id where b.name = '${name}'`);
    expect(rows).toHaveLength(1);
    expect(rows[0].offer_pct).toBeNull();
  } finally {
    await sql(request, `update school_offers set book_until = timestamptz '2026-12-21 00:00:00+03' where name = 'January intake'`);
  }
  expect(errors).toEqual([]);
});

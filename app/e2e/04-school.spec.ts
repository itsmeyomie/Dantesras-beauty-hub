import { Browser, expect, Locator, Page, test } from '@playwright/test';
import { answerAlert, choose, fill, loginAs, modal, segment, toast, view, watchErrors } from './helpers';
import { newPhone, payPrompt, signIn } from './portal-helpers';

// Module 3: school in the client app – book one or more courses, pay one month's fee per course to hold
// the places; the OWNER accepts (discount + teacher per course) or declines; the booking fee is
// non-refundable but counts toward the next booking; teachers see their students; balances update.

test.beforeEach(async ({ page, request }) => {
  await loginAs(page, request, 'owner');
});

const tomorrow = () => {
  const d = new Date(Date.now() + 86400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function pick(page: Page, ...courses: string[]) {
  for (const c of courses) await view(page).locator(`[data-course="${c}"]`).getByTestId('course-pick').click();
}

/** pick courses, fill the form; returns the booking sheet */
async function book(page: Page, courses: string[], toPay: string) {
  await page.goto('/portal/school');
  await pick(page, ...courses);
  await expect(view(page).getByTestId('book-bar')).toContainText(`${courses.length} course`);
  await view(page).getByTestId('book-open').click();
  const m = modal(page);
  await expect(m.getByText('Your booking')).toBeVisible();
  await expect(m.getByTestId('book-to-pay')).toHaveText(toPay);
  await m.getByTestId('book-guardian').fill('Mary Mother');
  await m.getByTestId('book-guardian-phone').fill('0722 999 888');
  await m.getByTestId('book-start').fill(tomorrow());
  return m;
}

async function sendAndPay(page: Page, m: Locator) {
  await agree(m);
  await m.getByTestId('book-send').click();
  await expect(m.getByText('Pay the booking fee')).toBeVisible();
  await payPrompt(page);
  await m.locator('ion-button').filter({ hasText: 'Done' }).click();
  await expect(m.getByTestId('book-done')).toContainText('Booked successfully');
  const no = ((await m.getByTestId('book-no').textContent()) ?? '').trim();
  expect(no).toMatch(/^SB-\d{4,}$/);
  await m.getByRole('button', { name: 'Done' }).click();
  return no;
}

async function ownerBookings(page: Page) {
  await page.goto('/school?tab=bookings');
  await expect(view(page).getByTestId('tab-bookings')).toBeVisible();
}

async function asStylist(browser: Browser, request: Parameters<typeof loginAs>[1]) {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await loginAs(p, request, 'stylist');
  return { ctx, p };
}

test('visitor sees courses with the booking fee and is asked to sign in to book', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/portal/school');
  const v = view(page);
  await expect(v.getByTestId('course')).toHaveCount(3);
  await expect(v.locator('[data-course="Hairdressing"]')).toContainText('KSh 8,000/month');
  await expect(v.locator('[data-course="Hairdressing"]').getByTestId('course-booking-fee')).toHaveText('KSh 8,000');
  await expect(v.locator('[data-course="Nail technology"]').getByTestId('course-booking-fee')).toHaveText('KSh 8,000');
  await expect(v.locator('[data-course="Make-up"]').getByTestId('course-booking-fee')).toHaveText('KSh 10,300');
  await pick(page, 'Make-up', 'Nail technology');
  await expect(v.getByTestId('book-bar')).toContainText('2 courses · KSh 18,300');
  await v.getByTestId('book-open').click();
  await expect(page).toHaveURL(/portal\/sign-in\?returnUrl=%2Fportal%2Fschool/);
  expect(errors).toEqual([]);
});

test('book 3 courses → owner accepts with discounts and a teacher → balances, payments, teacher list', async ({ page, browser, request }) => {
  const name = `Student ${Date.now() % 100000}`;
  await signIn(page, newPhone(), name);
  const m = await book(page, ['Hairdressing', 'Nail technology', 'Make-up'], 'KSh 26,300');
  const no = await sendAndPay(page, m);

  const card = view(page).locator(`[data-testid="school-booking"][data-no="${no}"]`);
  await expect(card.getByTestId('book-status')).toHaveText('Booked – place held');
  await expect(card.getByTestId('book-paid')).toHaveText('KSh 26,300 of KSh 26,300');

  // the same courses again for the same student are refused
  await page.goto('/portal/school');
  await pick(page, 'Make-up');
  await view(page).getByTestId('book-open').click();
  const again = modal(page);
  await agree(again);
  await again.getByTestId('book-send').click();
  await expect(again.getByText('You already booked Make-up')).toBeVisible();
  await again.getByRole('button', { name: 'Close' }).click();

  // owner: Bookings tab → accept with discounts and teachers
  await ownerBookings(page);
  const sb = view(page).locator(`[data-testid="sb-card"][data-no="${no}"]`);
  await expect(sb.getByTestId('sb-status')).toHaveText('Fee paid – place held');
  await expect(sb.getByTestId('sb-paid')).toHaveText('KSh 26,300 of KSh 26,300');
  await expect(sb).toContainText('Mary Mother');
  await sb.getByTestId('sb-accept').click();
  const a = modal(page);
  const hair = a.locator('[data-testid="sb-item"][data-course="Hairdressing"]');
  const nails = a.locator('[data-testid="sb-item"][data-course="Nail technology"]');
  const makeup = a.locator('[data-testid="sb-item"][data-course="Make-up"]');
  await choose(page, hair, 'Teacher', 'Wanjiku Kamau');
  await fill(nails, 'Discount', '10');
  await choose(page, nails, 'Discount in', '% of the course fee');
  await expect(nails.getByTestId('sb-new-total')).toHaveText('KSh 18,000');
  await expect(nails.getByTestId('sb-balance')).toHaveText('KSh 10,000');
  await fill(makeup, 'Discount', '2000');
  await expect(makeup.getByTestId('sb-balance')).toHaveText('KSh 5,700'); // 18,000 − 2,000 − 10,300
  await expect(hair.getByTestId('sb-balance')).toHaveText('KSh 16,000'); // 24,000 − 8,000
  await a.getByTestId('sb-accept-save').click();
  await toast(page, `${name} enrolled`);
  await expect(view(page).locator(`[data-testid="sb-card"][data-no="${no}"]`)).toHaveCount(0);
  await expect(view(page).getByTestId('sb-past').filter({ hasText: no })).toContainText('Accepted');

  // students list: teacher and balances
  await segment(view(page), 'Students');
  const rows = view(page).getByTestId('student-row').filter({ hasText: name });
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: 'Hairdressing' })).toContainText('Teacher: Wanjiku Kamau');
  await expect(rows.filter({ hasText: 'Make-up' })).toContainText('KSh 5,700');

  // owner records a cash payment of 5,000 on Hairdressing
  await rows.filter({ hasText: 'Hairdressing' }).click();
  const d = modal(page);
  await expect(d.getByTestId('student-teacher-line')).toContainText('Wanjiku Kamau');
  await expect(d).toContainText('Paid in the app when booking');
  await segment(d, 'Record payment');
  await choose(page, d.locator('app-payment-entry'), 'Method', 'Cash');
  await fill(d.locator('app-payment-entry'), 'Amount', '5000');
  await d.locator('ion-button').filter({ hasText: /^Record payment$/ }).click();
  await toast(page, 'Payment recorded');

  // the student sees the courses, discounts, teacher and the new balance
  await page.goto('/portal/school');
  const e = view(page).getByTestId('enrolment');
  await expect(e.filter({ hasText: 'Hairdressing' }).getByTestId('balance')).toHaveText('KSh 11,000');
  await expect(e.filter({ hasText: 'Hairdressing' }).getByTestId('enrol-teacher')).toContainText('Wanjiku Kamau');
  await expect(e.filter({ hasText: 'Nail technology' }).getByTestId('balance')).toHaveText('KSh 10,000');
  await expect(e.filter({ hasText: 'Nail technology' }).getByTestId('enrol-discount')).toContainText('KSh 2,000');
  await expect(e.filter({ hasText: 'Make-up' }).getByTestId('balance')).toHaveText('KSh 5,700');
  await expect(view(page).locator(`[data-testid="school-booking"][data-no="${no}"]`).getByTestId('book-status')).toHaveText('Accepted – welcome!');

  // the student pays part of Make-up by M-Pesa
  await e.filter({ hasText: 'Make-up' }).getByRole('button', { name: /Pay fees/ }).click();
  const sheet = modal(page);
  await sheet.getByTestId('stk-amount').locator('input').fill('700');
  await payPrompt(page);
  await sheet.locator('ion-button').filter({ hasText: 'Done' }).click();
  await expect(e.filter({ hasText: 'Make-up' }).getByTestId('balance')).toHaveText('KSh 5,000');

  // the teacher sees the student
  const { ctx, p } = await asStylist(browser, request);
  await p.goto('/my-students');
  await expect(view(p).getByTestId('my-student').filter({ hasText: name })).toContainText('Hairdressing');
  await p.goto('/my-day');
  await expect(view(p).getByTestId('my-students-link')).toBeVisible();
  await ctx.close();
});

test('declined booking keeps the fee as credit; the next booking only tops up; unpaid booking can be cancelled', async ({ page }) => {
  const name = `Applicant ${Date.now() % 100000}`;
  await signIn(page, newPhone(), name);
  const no = await sendAndPay(page, await book(page, ['Nail technology'], 'KSh 8,000'));

  // owner declines
  await ownerBookings(page);
  const sb = view(page).locator(`[data-testid="sb-card"][data-no="${no}"]`);
  await sb.getByTestId('sb-decline').click();
  await answerAlert(page, 'OK', 'Class is full – next intake in January');
  await toast(page, 'Booking declined');

  // client: not accepted, the fee is kept and counts
  await page.goto('/portal/school');
  const card = view(page).locator(`[data-testid="school-booking"][data-no="${no}"]`);
  await expect(card.getByTestId('book-status')).toHaveText('Not accepted');
  await expect(card).toContainText('School: Class is full – next intake in January');
  await expect(card).toContainText('non-refundable, but it counts when you book again');
  await expect(view(page).getByTestId('school-credit')).toContainText('KSh 8,000');

  // next booking: Hairdressing (8,000) is fully covered → nothing to pay
  const m = await book(page, ['Hairdressing'], 'KSh 0');
  await agree(m);
  await expect(m.getByTestId('book-send')).toHaveText('Book');
  await m.getByTestId('book-send').click();
  await expect(m.getByTestId('book-done')).toContainText('Booked successfully');
  await m.getByRole('button', { name: 'Done' }).click();
  const held = view(page).getByTestId('school-booking').filter({ hasText: 'Hairdressing' }).first();
  await expect(held.getByTestId('book-status')).toHaveText('Booked – place held');
  await expect(held).toContainText('From an earlier booking');
  await expect(view(page).getByTestId('school-credit')).toHaveCount(0);

  // Make-up: top up 10,300, close without paying → waiting → cancel
  const m2 = await book(page, ['Make-up'], 'KSh 10,300');
  await agree(m2);
  await m2.getByTestId('book-send').click();
  await expect(m2.getByText('Pay the booking fee')).toBeVisible();
  await m2.getByRole('button', { name: 'Close' }).click();
  const wait = view(page).getByTestId('school-booking').filter({ hasText: 'Make-up' }).first();
  await expect(wait.getByTestId('book-status')).toHaveText('Waiting for booking fee');
  await expect(wait.getByTestId('book-pay')).toContainText('KSh 10,300');
  await wait.getByTestId('book-cancel').click();
  await answerAlert(page, 'Cancel booking');
  await toast(page, 'Booking cancelled');
  await expect(wait.getByTestId('book-status')).toHaveText('Cancelled');
});

test('only the owner sees school bookings', async ({ browser, request }) => {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await loginAs(p, request, 'receptionist');
  await p.goto('/school');
  await expect(view(p).getByText('Active students')).toBeVisible();
  await expect(view(p).getByTestId('tab-bookings')).toHaveCount(0);
  const token = await p.evaluate(() => localStorage.getItem('dbh.staff.token'));
  const r = await request.post('http://localhost:54329/rest/v1/rpc/school_bookings_list', {
    data: { p_open: true }, headers: { 'x-staff-token': token ?? '' },
  });
  expect(r.ok()).toBeFalsy();
  await ctx.close();
});

/** the terms must be opened (read) before the agree box can be ticked */
export async function agree(m: Locator) {
  await m.getByTestId('book-terms-toggle').click();
  await m.getByTestId('book-agree').check();
}

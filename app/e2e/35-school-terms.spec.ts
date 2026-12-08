import { expect, test } from '@playwright/test';
import { fill, loginAs, modal, segment, toast, view, watchErrors } from './helpers';
import { newPhone, signIn } from './portal-helpers';

// School terms and conditions: everyone must read and agree before a booking / enrolment, and we keep the proof.

test.beforeEach(async ({ page, request }) => {
  await loginAs(page, request, 'owner');
});

const tomorrow = () => {
  const d = new Date(Date.now() + 86400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

test('client must read the terms before ticking; the agreement is recorded and the owner sees it', async ({ page }) => {
  const errors = watchErrors(page);
  const name = `Terms Student ${Date.now() % 100000}`;
  await signIn(page, newPhone(), name);
  await page.goto('/portal/school');
  await view(page).locator('[data-course="Hairdressing"]').getByTestId('course-pick').click();
  await view(page).getByTestId('book-open').click();
  const m = modal(page);
  await m.getByTestId('book-start').fill(tomorrow());

  // the box is locked until the terms are opened
  await expect(m.getByTestId('book-agree')).toBeDisabled();
  await expect(m.getByTestId('book-terms')).toHaveCount(0);
  await m.getByTestId('book-terms-toggle').click();
  const terms = m.getByTestId('book-terms');
  await expect(terms).toContainText('Monday to Friday');
  await expect(terms).toContainText('non-refundable');
  await expect(terms).toContainText('3 months');
  await expect(terms).toContainText('7 days');
  await expect(terms).toContainText('drop out');
  await expect(m.getByTestId('book-agree')).toBeEnabled();

  // not ticked → refused with a clear message
  await m.getByTestId('book-send').click();
  await expect(m.getByText('Tick that you agree to the terms and conditions')).toBeVisible();

  await m.getByTestId('book-agree').check();
  await m.getByTestId('book-send').click();
  await expect(m.getByText('Pay the booking fee')).toBeVisible();
  await m.getByRole('button', { name: 'Close' }).click();

  // the owner sees when they agreed and which version
  await page.goto('/school?tab=bookings');
  const card = view(page).getByTestId('sb-card').filter({ hasText: name });
  await expect(card.getByTestId('sb-terms')).toContainText('Agreed to the terms (2026-12-v1) on');
  expect(errors).toEqual([]);
});

test('at the desk the student must agree to the terms before being enrolled', async ({ page }) => {
  const errors = watchErrors(page);
  const name = `Desk Student ${Date.now() % 100000}`;
  await page.goto('/school');
  await segment(view(page), 'Students');
  await view(page).locator('ion-button').filter({ hasText: /^Enrol$/ }).click();
  const m = modal(page);
  await fill(m, 'Full name', name);
  await fill(m, 'Phone', '0711222333');

  await expect(m.getByTestId('desk-agree')).toBeDisabled();
  await m.getByTestId('student-save').click();
  await expect(page.getByText('The student must read and agree to the terms and conditions first')).toBeVisible();

  await m.getByTestId('desk-terms-toggle').click();
  await expect(m.getByTestId('desk-terms')).toContainText('Monday to Friday');
  await m.getByTestId('desk-agree').check();
  await m.getByTestId('student-save').click();
  await toast(page, 'Student saved');

  await view(page).getByTestId('student-row').filter({ hasText: name }).click();
  await expect(modal(page).getByTestId('student-terms-line')).toContainText('Agreed to the terms (2026-12-v1)');
  expect(errors).toEqual([]);
});

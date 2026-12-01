import { expect, Page, test } from '@playwright/test';
import { loginAs, view } from './helpers';
import { newPhone, signIn } from './portal-helpers';

// The new account screens (email code, where you're signed in, change email) fit the screen.
async function fits(page: Page, name: string) {
  await page.waitForTimeout(500);
  await page.screenshot({ path: `e2e-results/fit/${test.info().project.name}-${name}.png` });
  const bad = await page.evaluate(() => {
    const w = window.innerWidth;
    return [...document.querySelectorAll<HTMLElement>('ion-router-outlet .ion-page:not(.ion-page-hidden) *')]
      .filter((el) => { const r = el.getBoundingClientRect(); return r.width && r.right > w + 1; })
      .slice(0, 5).map((el) => `${el.tagName.toLowerCase()}.${el.className} → ${Math.round(el.getBoundingClientRect().right)} > ${w}`);
  });
  expect(bad, name).toEqual([]);
}
test('account screens fit the screen', async ({ page, request, browser }) => {
  await page.goto('/staff/sign-in');
  const v = view(page);
  await v.getByTestId('tab-create').click();
  await v.getByTestId('su-name').fill('Fit Person With A Long Name');
  await v.getByTestId('su-email').fill(`fit.person.with.a.very.long.email.${Date.now()}@example.com`);
  await v.getByTestId('su-password').fill('secret12');
  await v.getByTestId('su-submit').click();
  await expect(v.getByTestId('su-code')).toBeVisible();
  await fits(page, 'staff-verify');

  const ctx = await browser.newContext({ ...test.info().project.use });
  const s = await ctx.newPage();
  await loginAs(s, request, 'stylist');
  await s.goto('/me');
  await expect(view(s).getByTestId('devices')).toBeVisible();
  await view(s).getByTestId('devices').scrollIntoViewIfNeeded();
  await fits(s, 'staff-devices');
  await ctx.close();

  const c = await browser.newContext({ ...test.info().project.use });
  const p = await c.newPage();
  await signIn(p, newPhone(), 'Fit Client');
  await p.goto('/portal/account');
  await view(p).getByTestId('acc-email-change').click();
  await view(p).getByTestId('acc-new-email').fill('a.long.new.email.address.for.fit@example.com');
  await view(p).getByTestId('acc-email-send').click();
  await expect(view(p).getByTestId('acc-email-code')).toBeVisible();
  await fits(p, 'client-email-change');
  await c.close();
});

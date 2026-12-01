import { expect, test } from '@playwright/test';
import { loginAs, view } from './helpers';

// Service picker (checkout and new booking): a search box narrows the list to matching services.
test('search services at checkout: narrows the list, no match message, clear brings it back', async ({ page, request }) => {
  await loginAs(page, request, 'owner');
  await page.goto('/checkout');
  const v = view(page);
  const box = v.getByTestId('service-search').locator('input');
  const options = async () => {
    await v.getByTestId('service-select').click();
    const sheet = page.locator('ion-action-sheet').filter({ visible: true });
    await sheet.locator('button').first().waitFor();
    const texts = (await sheet.locator('button').allTextContents()).map((t) => t.trim()).filter((t) => t && t !== 'Cancel');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    return texts;
  };
  const all = await options();
  expect(all.length).toBeGreaterThan(5);

  await box.fill('knotless');
  await expect.poll(async () => (await options()).length, { timeout: 15000 }).toBeLessThan(all.length);
  const some = await options();
  expect(some.length).toBeGreaterThan(0);
  expect(some.length).toBeLessThan(all.length);
  for (const t of some) expect(t.toLowerCase()).toContain('knotless');

  await box.fill('zzzz nothing');
  await expect.poll(options, { timeout: 15000 }).toEqual(['No service matches']);

  await box.fill('');
  await expect.poll(async () => (await options()).length, { timeout: 15000 }).toBe(all.length);
});

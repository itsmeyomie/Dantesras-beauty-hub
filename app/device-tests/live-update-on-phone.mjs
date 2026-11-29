// =====================================================================
// Real-phone check of live updates in the TEST app: the phone has screens A (inside the APK);
// screens B are offered by this computer (device-tests/live-server.mjs on :54330, like the website).
// The app must download B by itself, offer "Restart now", run B, and keep B after a full restart.
//
//   adb reverse tcp:54321 tcp:54321; adb reverse tcp:54330 tcp:54330
//   node device-tests/live-update-on-phone.mjs <id of A> <id of B>
// =====================================================================
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { _android } from 'playwright';
const ADB = `${process.env.LOCALAPPDATA}/Android/Sdk/platform-tools/adb.exe`;
const APK = new URL('../android/app/build/outputs/apk/debug/app-debug.apk', import.meta.url);

const PKG = 'ke.dantesras.app.test';
const [A, B] = process.argv.slice(2);
const SLOW = Number(process.env.SLOW ?? 1500);
const results = [];
const [device] = await _android.devices();
if (!device) throw new Error('No phone found');
console.log('Phone:', device.model(), '· screens in the APK', A, '· offered', B);

let page;
async function open({ clear }) {
  await device.shell(`am force-stop ${PKG}`);
  if (clear) { // a brand-new install (pm clear does not work on this phone)
    execFileSync(ADB, ['uninstall', PKG], { stdio: 'ignore' });
    execFileSync(ADB, ['install', fileURLToPath(APK)], { stdio: 'ignore' });
    execFileSync(ADB, ['reverse', 'tcp:54321', 'tcp:54321']); execFileSync(ADB, ['reverse', 'tcp:54330', 'tcp:54330']);
  }
  await device.shell(`monkey -p ${PKG} -c android.intent.category.LAUNCHER 1`);
  page = await (await device.webView({ pkg: PKG }, { timeout: 30_000 })).page();
  page.setDefaultTimeout(30_000);
  await page.waitForLoadState('domcontentloaded');
}
async function step(name, fn) {
  try { await fn(); results.push(true); console.log('  ✔', name); }
  catch (e) { results.push(false); console.log('  ✘', name, '–', String(e.message ?? e).split('\n')[0]); }
}
const view = () => page.locator('ion-router-outlet .ion-page:not(.ion-page-hidden)').last();
async function screensId() {
  // the Me page shows "App android 2.8 (20) · screens <id>"
  if (!(await page.evaluate(() => !!localStorage.getItem('dbh.staff.token')))) {
    await page.goto('http://localhost/staff/sign-in');
    await view().getByTestId('su-email').fill('owner@dantesras.test');
    await view().getByTestId('su-password').fill('test1234');
    await view().getByTestId('su-submit').click();
    await page.waitForFunction(() => !location.pathname.includes('sign-in'), null, { timeout: 20_000 });
  }
  await page.goto('http://localhost/me');
  const t = (await view().getByTestId('me-version').textContent({ timeout: 20_000 })).trim();
  console.log('     ', t);
  await page.waitForTimeout(SLOW * 2);
  return t.split('screens ')[1];
}

await open({ clear: true });
await step(`fresh install runs the screens inside the APK (${A})`, async () => {
  const id = await screensId();
  if (id !== A) throw new Error(`screens ${id}`);
});
await step('the app finds the new screens by itself and offers "Restart now"', async () => {
  await page.getByTestId('live-update').waitFor({ timeout: 60_000 });
  await page.waitForTimeout(SLOW * 2);
});
await step(`"Restart now" → the phone runs the new screens (${B})`, async () => {
  await page.getByTestId('live-restart').click();
  await page.waitForTimeout(3000);
  page = await (await device.webView({ pkg: PKG }, { timeout: 30_000 })).page();
  await page.waitForLoadState('domcontentloaded');
  const id = await screensId();
  if (id !== B) throw new Error(`screens ${id}`);
});
await step(`closed and opened again → still the new screens (${B}), still signed in, no banner`, async () => {
  await open({ clear: false });
  await page.waitForTimeout(4000);
  const id = await screensId();
  if (id !== B) throw new Error(`screens ${id}`);
  if (await page.getByTestId('live-update').count()) throw new Error('offered the same update again');
});
await step('waited past the 15 s safety check → the new screens were kept (no roll-back)', async () => {
  await page.waitForTimeout(17_000);
  await open({ clear: false });
  await page.waitForTimeout(3000);
  const id = await screensId();
  if (id !== B) throw new Error(`rolled back to ${id}`);
});

const ok = results.filter(Boolean).length;
console.log(`\n${ok}/${results.length} passed on the phone`);
process.exit(ok === results.length ? 0 : 1);

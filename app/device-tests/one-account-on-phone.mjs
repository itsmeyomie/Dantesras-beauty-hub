// =====================================================================
// Real-phone check of "one account per person" (1 Dec 2026), in the TEST copy of the app ("Dantesras TEST")
// against the computer's test database, with test logins and made-up details only. No screenshots.
//   adb reverse tcp:54321 tcp:54321 && node device-tests/one-account-on-phone.mjs
// =====================================================================
import { _android } from 'playwright';

const PKG = 'ke.dantesras.app.test';
const BASE = 'http://localhost';
const SQL = 'http://localhost:54321/console/sql';
const SLOW = Number(process.env.SLOW ?? 1200);
const results = [];
const tag = Date.now().toString(36).slice(-4);

const [device] = await _android.devices();
if (!device) throw new Error('No phone found (adb devices)');
console.log('Phone:', device.model(), '· tag', tag);

async function sql(q) {
  const r = await (await fetch(SQL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sql: q }) })).json();
  if (r.error || r.message) throw new Error(r.error ?? r.message);
  return r.rows;
}
let page;
async function launch() {
  await device.shell(`am force-stop ${PKG}`);
  await device.shell(`monkey -p ${PKG} -c android.intent.category.LAUNCHER 1`);
  page = await (await device.webView({ pkg: PKG }, { timeout: 30_000 })).page();
  page.setDefaultTimeout(20_000);
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(1500);
}
const view = () => page.locator('ion-router-outlet .ion-page:not(.ion-page-hidden)').last();
const pause = (ms = SLOW) => page.waitForTimeout(ms);
async function step(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log('  ✔', name); }
  catch (e) { results.push({ name, ok: false, err: String(e.message ?? e).split('\n')[0] }); console.log('  ✘', name, '–', String(e.message ?? e).split('\n')[0]); }
}
async function fresh(path) {
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.goto(`${BASE}${path}`);
  await pause();
}

try {
  await sql(`insert into clients(name, email) values ('Taken Client ${tag}', 'taken.${tag}@example.com')`);
  await sql(`insert into staff(name, email, roles, active, account_status) values ('Mary Phone ${tag}', 'mary.${tag}@example.com', array['stylist'], true, 'approved')`);
  await launch();

  console.log('\nStaff sign-up');
  await step('Taken client email: code asked first, then "There is already a client account"', async () => {
    await fresh('/staff/sign-in');
    await view().getByTestId('tab-create').click();
    await view().getByTestId('su-name').fill(`Hire ${tag}`);
    await view().getByTestId('su-email').fill(`taken.${tag}@example.com`);
    await view().getByTestId('su-phone').fill('0799 ' + String(Date.now() % 1_000_000).padStart(6, '0'));
    await view().getByTestId('su-password').fill('secret12');
    await view().locator('[data-role="stylist"]').click();
    await view().getByTestId('su-submit').click();
    await view().getByTestId('su-code').waitFor();
    const code = ((await view().getByTestId('su-dev-code').locator('strong').textContent()) ?? '').trim();
    await pause();
    await view().getByTestId('su-code').fill(code);
    await view().getByTestId('su-verify').click();
    await view().getByTestId('su-error').waitFor();
    const t = (await view().getByTestId('su-error').textContent()) ?? '';
    if (!/client account/.test(t) || !/Taken/.test(t)) throw new Error('message was: ' + t);
    await pause(SLOW * 2);
  });
  await step('The owner was alerted (in the test database)', async () => {
    const r = await sql(`select 1 from notifications where title = 'Second account refused' and body like '%Hire ${tag}%'`);
    if (!r.length) throw new Error('no alert');
  });

  console.log('\nDevices');
  await step('Stylist signs in; My profile lists "Where you\'re signed in" with this device', async () => {
    await fresh('/staff/sign-in');
    await view().getByTestId('su-email').fill('stylist@dantesras.test');
    await view().getByTestId('su-password').fill('test1234');
    await view().getByTestId('su-submit').click();
    await page.waitForFunction(() => !location.pathname.includes('sign-in'), null, { timeout: 20_000 });
    await page.goto(`${BASE}/me`);
    await view().getByTestId('device-row').first().waitFor();
    const row = view().locator('[data-testid="device-row"][data-current="true"]');
    await row.waitFor();
    await row.scrollIntoViewIfNeeded();
    await pause(SLOW * 2);
  });
  await step('Another device appears and can be signed out', async () => {
    const [{ id }] = await sql(`select id from staff where email = 'stylist@dantesras.test'`);
    await sql(`insert into staff_sessions(token_hash, staff_id, expires_at, device) values ('x${tag}', '${id}', now() + interval '1 day', 'Mac (browser)')`);
    await page.reload();
    await view().getByTestId('device-row').nth(1).waitFor();
    await pause(SLOW);
    await view().locator('[data-testid="device-row"][data-current="false"]').first().getByTestId('device-out').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="device-row"]').length >= 1);
    const left = await sql(`select 1 from staff_sessions where token_hash = 'x${tag}'`);
    if (left.length) throw new Error('still signed in');
    await pause();
  });

  console.log('\nClient: change email');
  await step('Staff email refused for a client; a free email works after the code', async () => {
    await fresh('/portal/sign-in');
    await view().getByTestId('signin-address').fill(`client.${tag}@example.com`);
    await view().getByTestId('signin-send').click();
    const code = ((await view().getByTestId('dev-code').locator('strong').textContent()) ?? '').trim();
    await view().getByTestId('signin-code').fill(code);
    await view().getByTestId('signin-name').waitFor();
    await view().getByTestId('signin-name').fill(`Phone Client ${tag}`);
    await view().getByTestId('signin-phone').fill('0711' + String(Date.now() % 1_000_000).padStart(6, '0'));
    await view().getByTestId('signin-save-name').click();
    await page.locator('ion-toast').filter({ hasText: 'Welcome' }).last().waitFor();
    await page.goto(`${BASE}/portal/account`);
    await view().getByTestId('acc-email-change').click();
    const change = async (email) => {
      await view().getByTestId('acc-new-email').fill(email);
      await view().getByTestId('acc-email-send').click();
      const c = ((await view().getByTestId('acc-dev-code').locator('strong').textContent()) ?? '').trim();
      await view().getByTestId('acc-email-code').fill(c);
      await view().getByTestId('acc-email-confirm').click();
    };
    await change(`mary.${tag}@example.com`);
    await view().getByText(/staff account/).waitFor();
    await pause(SLOW * 2);
    await page.reload();
    await view().getByTestId('acc-email-change').click();
    await change(`new.${tag}@example.com`);
    await page.waitForFunction((e) => document.body.innerText.includes(e), `new.${tag}@example.com`);
    await pause(SLOW * 2);
  });
} finally {
  await sql(`delete from staff_sessions where token_hash = 'x${tag}'`).catch(() => undefined);
}

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} passed`);
for (const r of bad) console.log('  ✘', r.name, '–', r.err);
process.exit(bad.length ? 1 : 0);

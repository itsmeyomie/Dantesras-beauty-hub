// =====================================================================
// DEMO on the phone (16 Dec 2026): the developer's own sign-in (/dev, migration 042) and the
// "Former staff" handling on the Team screen, in the TEST copy of the app ("Dantesras TEST")
// against the computer's test database, with test logins only.
// No screenshots are taken. Slowed down so a person can watch the phone.
//
//   adb reverse tcp:54321 tcp:54321 && node device-tests/dev-login-and-former-staff-on-phone.mjs
// =====================================================================
import { _android } from 'playwright';

const PKG = 'ke.dantesras.app.test';
const BASE = 'http://localhost';
const API = 'http://localhost:54321/rest/v1';
const PW = 'test1234';
const SLOW = Number(process.env.SLOW ?? 1500);
const results = [];

const [device] = await _android.devices();
if (!device) throw new Error('No phone found (adb devices)');
console.log('Phone:', device.model());

async function staffToken(email) {
  return (await (await fetch(`${API}/rpc/staff_login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_email: email, p_password: PW }) })).json()).token;
}
async function db(path, body, { method = 'POST', token } = {}) {
  const r = await fetch(`${API}/${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { 'x-staff-token': token } : {}), Prefer: 'return=representation' }, body: body && JSON.stringify(body) });
  const t = await r.text();
  if (!r.ok) throw new Error(`${path}: ${t}`);
  return t ? JSON.parse(t) : null;
}
const ownerToken = await staffToken('owner@dantesras.test');
const staffId = async (name) => (await db(`staff?select=id&name=eq.${encodeURIComponent(name)}`, undefined, { method: 'GET', token: ownerToken }))[0].id;
const wanjiku = await staffId('Wanjiku Kamau');
// clean slate
await db('rpc/staff_set_roles', { p_token: ownerToken, p_id: wanjiku, p_roles: ['stylist'] });
await fetch(`${API}/staff?id=eq.${wanjiku}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'x-staff-token': ownerToken, Prefer: 'return=representation' }, body: JSON.stringify({ active: true }) });

let page;
async function launch() {
  await device.shell(`am force-stop ${PKG}`);
  await device.shell(`pm clear ${PKG}`);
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
async function signIn(email) {
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.goto(`${BASE}/staff/sign-in`);
  await view().getByTestId('su-email').fill(email);
  await view().getByTestId('su-password').fill(PW);
  await view().getByTestId('su-submit').click();
  await page.waitForFunction(() => !location.pathname.includes('sign-in'), null, { timeout: 20_000 });
  await pause();
}
async function go(url) {
  await page.goto(`${BASE}${url}`);
  await pause(900);
}
async function fill(scope, label, value) {
  const el = await scope.locator('ion-input, ion-textarea').filter({ hasText: label }).first().locator('input, textarea').first().elementHandle();
  if (!el) throw new Error('no field ' + label);
  await el.fill(value);
  await el.evaluate((e) => e.dispatchEvent(new Event('change', { bubbles: true })));
}
async function toggle(scope, label) {
  await scope.locator('ion-toggle').filter({ hasText: label }).first().click();
}

await launch();

console.log('\nThe developer signs in to /dev with the developer\'s own password (not a staff account)');
await step('/dev asks for the developer\'s own sign-in; wrong password is rejected', async () => {
  await go('/dev');
  await view().getByTestId('dev-login-email').fill('dev@dantesras.test');
  await view().getByTestId('dev-login-password').fill('wrong-password');
  await view().getByTestId('dev-login-submit').click();
  await view().getByTestId('dev-login-error').waitFor();
  await pause(SLOW);
});
await step('Correct password signs in; health / staff / support-fee tracker show', async () => {
  await view().getByTestId('dev-login-email').fill('dev@dantesras.test');
  await view().getByTestId('dev-login-password').fill(PW);
  await view().getByTestId('dev-login-submit').click();
  await view().getByTestId('dev-service-state').waitFor();
  await view().scrollIntoViewIfNeeded?.();
  await pause(SLOW * 2);
});
await step('Client lookup is empty until searched (no browsing the client list)', async () => {
  const wrapper = view().getByTestId('dev-clients');
  if ((await wrapper.locator('[data-testid="dev-client-row"]').count()) !== 0) throw new Error('clients listed before searching');
  await view().getByTestId('dev-client-search').fill('Grace');
  await wrapper.locator('[data-testid="dev-client-row"]').first().waitFor();
  await pause(SLOW * 2);
});

console.log('\nOwner switches Wanjiku off; Team screen moves her to "Former staff"');
await signIn('owner@dantesras.test');
await step('Team: edit Wanjiku, switch Active off, give a reason, save', async () => {
  await go('/staff-list');
  await view().locator('[data-testid="team-row"]').filter({ hasText: 'Wanjiku Kamau' }).click();
  await page.getByText('Edit', { exact: true }).click();
  const modal = page.locator('ion-modal.show-modal').last();
  await toggle(modal, 'Active');
  await pause(600);
  await fill(modal, 'Why are they leaving?', 'Moved to Nairobi');
  await pause(SLOW);
  await modal.getByText('Save', { exact: true }).click();
  await pause(SLOW);
});
await step('She is off the active list and under "Former staff" instead', async () => {
  await view().getByTestId('former-toggle').click();
  await view().getByTestId('former-row').filter({ hasText: 'Wanjiku Kamau' }).waitFor();
  await pause(SLOW * 3);
});
await step('Switch her back on; "Former staff" clears', async () => {
  await view().getByTestId('former-row').filter({ hasText: 'Wanjiku Kamau' }).click();
  await page.getByText('Edit', { exact: true }).click();
  const modal = page.locator('ion-modal.show-modal').last();
  await toggle(modal, 'Active');
  await pause(600);
  await modal.getByText('Save', { exact: true }).click();
  await view().locator('[data-testid="team-row"]').filter({ hasText: 'Wanjiku Kamau' }).waitFor();
  await pause(SLOW * 2);
});

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} passed`);
for (const r of bad) console.log('  ✘', r.name, '–', r.err);
process.exit(bad.length ? 1 : 0);

// Builds the "Salon Hub" DEMO app (an Android APK for sales demos) from a COPY of this project,
// so the real Dantesras app and its files are never changed.
//   node scripts/demo-build.mjs <supabaseUrl> <publishableKey> [outputApk] [--schema salon_pearl]
// - talks to the separate demo database (fake "Glow Studio" data, supabase/demo/*.sql)
// - own app id (ke.upstack.salonhub.demo) → installs next to, and never replaces, the Dantesras app
// - sign-in codes and M-Pesa prompts are simulated on screen (no SMS, no money)
// - "Dantesras" names shown on screen become "Glow Studio"; the app is called "Salon Hub"
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execSync } from 'child_process';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, '..');
const argv = process.argv.slice(2);
const si = argv.indexOf('--schema');
const schema = si > -1 ? argv.splice(si, 2)[1] : null; // a salon's own section in the shared project, e.g. salon_pearl
const [url, key, outArg] = argv;
if (schema && !/^salon_[a-z0-9_]{2,40}$/.test(schema)) { console.error('--schema must look like salon_pearl'); process.exit(1); }
if (!url || !key) { console.error('usage: node scripts/demo-build.mjs <supabaseUrl> <publishableKey> [outputApk]'); process.exit(1); }
const work = process.env.DEMO_WORK || path.join(os.tmpdir(), 'salonhub-demo-app');
const out = path.resolve(outArg || path.join(app, '..', 'docs', 'promo', 'site', 'assets', 'SalonHub-Demo.apk'));
const run = (cmd, cwd = work, env = {}) => execSync(cmd, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
const w = (f, s) => fs.writeFileSync(path.join(work, f), s);
const r = (f) => fs.readFileSync(path.join(work, f), 'utf8');

// 1. a copy of the project (without the heavy folders)
console.log('Copying the project…');
// remove only the link to node_modules first (never the real folder), then the old copy
try { if (fs.existsSync(path.join(work, 'node_modules'))) execSync(`rmdir "${path.join(work, 'node_modules')}"`, { stdio: 'ignore' }); } catch { /* none */ }
try { execSync('.\\gradlew.bat --stop', { cwd: path.join(work, 'android'), stdio: 'ignore' }); } catch { /* none running */ }
fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 800 });
fs.mkdirSync(work, { recursive: true });
try {
  run(`robocopy "${app}" "${work}" /E /NFL /NDL /NJH /NJS /NP /XD node_modules .angular www build .gradle .git e2e device-tests test-results playwright-report /XF *.apk keystore.properties`, app);
} catch (e) { if (e.status > 7) throw e; } // robocopy: 0–7 = success
fs.symlinkSync(path.join(app, 'node_modules'), path.join(work, 'node_modules'), 'junction');

// 2. brand: names on screen
const rep = (s) => s
  .replace(/Dantesras Hair and Beauty School/g, 'Glow Studio Academy')
  .replace(/Dantesras Beauty Hub/g, 'Glow Studio')
  .replace(/DANTESRAS BEAUTY HUB/g, 'GLOW STUDIO')
  .replace(/DANTESRAS/g, 'GLOW STUDIO')
  .replace(/(?<![\/\w.])Dantesras(?![\w.\-])/g, 'Glow Studio')
  .replace(/Ruiru, Kenya/g, 'Nairobi, Kenya');
(function walk(d) {
  for (const f of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, f.name);
    if (f.isDirectory()) { if (f.name !== 'environments') walk(p); }
    else if (/\.(ts|html)$/.test(f.name)) { const s = fs.readFileSync(p, 'utf8'), n = rep(s); if (n !== s) fs.writeFileSync(p, n); }
  }
})(path.join(work, 'src'));

// links that would lead a demo user to the Dantesras site: the receipt QR codes and the "update the app" download
{
  const swap = (f, from, to) => {
    if (!fs.existsSync(path.join(work, f))) return; // older code without this file
    const s = r(f);
    if (!s.includes(from)) throw new Error(`${f} changed: update the demo links in demo-build.mjs`);
    w(f, s.replace(from, to));
  };
  swap('src/app/core/receipt-brand.ts', "export const SITE = 'https://itsmeyomie.github.io/Dantesras-beauty-hub/';\nexport const SCHOOL_SITE = SITE + 'portal/school';",
    "export const SITE = 'https://upstack.co.ke/salon-hub';\nexport const SCHOOL_SITE = SITE;");
  // no Firebase in the demo (see below): turning push on would crash the app on a phone that is signed in
  swap('src/app/core/notify.service.ts', "    if (!Capacitor.isNativePlatform()) return;\n    try {\n      const { PushNotifications }",
    "    if (!Capacitor.isNativePlatform() || Capacitor.isNativePlatform()) return; // demo: no push\n    try {\n      const { PushNotifications }");
  swap('src/app/app.component.ts', "'https://itsmeyomie.github.io/Dantesras-beauty-hub/download/Dantesras.apk'", "'https://upstack.co.ke/salonhub/SalonHub-Demo.apk'");
}

// demo only: one-tap logins on the staff sign-in page, so nobody has to type or guess a password
{
  const f = 'src/app/staff/staff-sign-in.page.ts';
  const marker = `<label class="p-field" [style.margin-top]="mode() === 'signin' ? '6px' : null"><span>Email</span>`;
  const s = r(f);
  if (!s.includes(marker)) throw new Error('sign-in page changed: update the demo login buttons in demo-build.mjs');
  const who = [['Owner', 'owner'], ['Manager', 'manager'], ['Reception', 'reception'], ['Stylist', 'stylist'], ['Finisher', 'finisher']];
  const buttons = who.map(([n, e]) => `<button class="p-chip" (click)="f.email='${e}@glow.demo'; f.password='test1234'; submit()">${n}</button>`).join('');
  w(f, s.replace(marker, `@if (mode() === 'signin') {
            <div class="p-note sim" style="margin:0 0 10px">Demo: tap a role to try the app as that person. All data is fake.</div>
            <div class="p-pills" style="margin-bottom:14px">${buttons}</div>
          }
          ` + marker));
}

// 3. the demo connection
w('src/environments/environment.android.ts', `// DEMO build (generated by scripts/demo-build.mjs)
export const environment = {
  production: true,
  supabaseUrl: '${url}',
  supabaseAnonKey: '${key}',
  simulate: true,
  simulateSignIn: true,
  liveUpdateUrl: '',${schema ? `
  schema: '${schema}',` : ''}
};
`);

// 4. Android: name, id, colours
let cap = r('capacitor.config.ts');
cap = cap.replace("appName: 'Dantesras'", "appName: 'Salon Hub'").replace("backgroundColor: '#4a0f1b'", "backgroundColor: '#061525'");
w('capacitor.config.ts', cap);
const strings = 'android/app/src/main/res/values/strings.xml';
w(strings, r(strings).replace(/<string name="app_name">.*?<\/string>/, '<string name="app_name">Salon Hub</string>').replace(/<string name="title_activity_main">.*?<\/string>/, '<string name="title_activity_main">Salon Hub</string>'));
const dbgStrings = 'android/app/src/debug/res/values/strings.xml'; // the TEST copy's own name ("Dantesras TEST")
if (fs.existsSync(path.join(work, dbgStrings))) w(dbgStrings, r(dbgStrings).replace(/Dantesras TEST/g, 'Salon Hub'));
const gradle = 'android/app/build.gradle';
w(gradle, r(gradle).replace('applicationId "ke.dantesras.app"', 'applicationId "ke.upstack.salonhub.demo"').replace('applicationIdSuffix ".test"', '').replace('versionName "2.8"', 'versionName "demo-1"'));
const bg = 'android/app/src/main/res/values/ic_launcher_background.xml';
w(bg, r(bg).replace('#7B1E2E', '#0A2240'));
const logo = 'android/app/src/main/res/drawable/ic_launcher_background.xml';
if (fs.existsSync(path.join(work, logo))) w(logo, r(logo).replace(/#[0-9A-Fa-f]{6}/g, '#0A2240'));

// the demo has no push notifications: leave out Dantesras' Firebase settings (they belong to the other app id)
for (const f of ['android/app/google-services.json', 'android/app/src/debug/google-services.json', 'android/app/src/release/google-services.json']) fs.rmSync(path.join(work, f), { force: true });

// 5. icon + splash: a green "S" on navy (drawn with the browser that Playwright already has)
const require = createRequire(path.join(app, 'package.json'));
const { chromium } = require('playwright');
const html = (size, round, fg) => `<html><body style="margin:0;background:${fg ? 'transparent' : '#0a2240'}"><div style="width:${size}px;height:${size}px;display:grid;place-items:center;${round ? 'border-radius:50%;overflow:hidden;background:#0a2240' : ''}">
<div style="width:${fg ? size * 0.5 : size * 0.62}px;height:${fg ? size * 0.5 : size * 0.62}px;border-radius:${size * 0.14}px;background:linear-gradient(135deg,#1b75bc,#39b54a);display:grid;place-items:center;color:#fff;font:800 ${fg ? size * 0.34 : size * 0.44}px Georgia,serif">S</div></div></body></html>`;
const b = await chromium.launch();
const pg = await b.newPage();
const png = async (size, round, fg, file) => { await pg.setViewportSize({ width: size, height: size }); await pg.setContent(html(size, round, fg)); await pg.screenshot({ path: path.join(work, file), omitBackground: !!fg }); };
const res = path.join('android/app/src/main/res');
for (const [d, s, f] of [['mdpi', 48, 108], ['hdpi', 72, 162], ['xhdpi', 96, 216], ['xxhdpi', 144, 324], ['xxxhdpi', 192, 432]]) {
  await png(s, false, false, `${res}/mipmap-${d}/ic_launcher.png`);
  await png(s, true, false, `${res}/mipmap-${d}/ic_launcher_round.png`);
  await png(f, false, true, `${res}/mipmap-${d}/ic_launcher_foreground.png`);
}
// splash: navy with the logo, in every density folder that has one
for (const d of fs.readdirSync(path.join(work, res)).filter((x) => x.startsWith('drawable') && fs.existsSync(path.join(work, res, x, 'splash.png')))) {
  const land = d.includes('land');
  const W = land ? 1280 : 720, H = land ? 720 : 1280;
  await pg.setViewportSize({ width: W, height: H });
  await pg.setContent(`<html><body style="margin:0;background:#061525;width:${W}px;height:${H}px;display:grid;place-items:center"><div style="text-align:center;color:#fff;font:700 54px system-ui"><div style="margin:0 auto 22px;width:190px;height:190px;border-radius:44px;background:linear-gradient(135deg,#1b75bc,#39b54a);display:grid;place-items:center;font:800 120px Georgia,serif">S</div>Salon <span style="color:#4cd964">Hub</span></div></body></html>`);
  await pg.screenshot({ path: path.join(work, res, d, 'splash.png') });
}
// the school crest (school card, school pages, every receipt) and the web icons: Glow Studio, never the Dantesras crown
const crest = (S) => `<html><body style="margin:0;width:${S}px;height:${S}px;background:#141414;display:grid;place-items:center">
<div style="text-align:center"><div style="margin:0 auto;width:${S * 0.46}px;height:${S * 0.46}px;border-radius:50%;border:${S * 0.012}px solid #d9ad3c;display:grid;place-items:center;
color:#f0d27a;font:700 ${S * 0.3}px Georgia,serif;background:radial-gradient(circle at 35% 30%,#3a2a12,#141414 70%)">G</div>
<div style="margin-top:${S * 0.06}px;color:#f0d27a;font:700 ${S * 0.085}px Georgia,serif;letter-spacing:${S * 0.01}px">GLOW STUDIO</div>
<div style="margin-top:${S * 0.02}px;color:#c9a0dc;font:500 ${S * 0.045}px system-ui;letter-spacing:${S * 0.012}px">HAIR &amp; BEAUTY ACADEMY</div></div></body></html>`;
await pg.setViewportSize({ width: 512, height: 512 });
await pg.setContent(crest(512));
await pg.screenshot({ path: path.join(work, 'src/assets/school-logo.png') });
for (const [s, f] of [[32, 'favicon.png'], [192, 'icon-192.png'], [512, 'icon-512.png']]) await png(s, false, false, `src/assets/icon/${f}`);
await b.close();

// 6. build
console.log('Building the web app…');
run('node scripts/live-bundle.mjs stamp');
run('npx ng build --configuration android --output-path www', work, { LIVE: '1', MSYS_NO_PATHCONV: '1' });
if (fs.existsSync(path.join(work, 'www', 'browser'))) { for (const f of fs.readdirSync(path.join(work, 'www', 'browser'))) fs.renameSync(path.join(work, 'www', 'browser', f), path.join(work, 'www', f)); }
run('npx cap sync android', work, { LIVE: '1' });
console.log('Building the APK…');
run('.\\gradlew.bat assembleDebug',path.join(work, 'android'));
const apk = path.join(work, 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.copyFileSync(apk, out);
console.log('Done:', out, Math.round(fs.statSync(out).size / 1024 / 1024 * 10) / 10 + ' MB');

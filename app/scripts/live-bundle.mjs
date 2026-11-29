// =====================================================================
// Live updates for the Android app (no new APK needed).
//
//   1. node scripts/live-bundle.mjs stamp                 → new build id into src/app/core/build-info.ts
//   2. LIVE=1 npx ng build --configuration android        → www/
//   3. node scripts/live-bundle.mjs pack <outDir> <minVersionCode> ["what is new"]
//        → <outDir>/bundle-<id>.zip + <outDir>/bundle.json
//   4. copy <outDir> to the website: gh-pages/download/live/
//
// minVersionCode: the oldest APK these screens work with (an APK with every native part they use).
// The APK itself is built after step 1–2 too, so it knows its own build id and never takes older screens.
// =====================================================================
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const infoFile = path.join(root, 'src/app/core/build-info.ts');
const [cmd, outDir, minVc, note] = process.argv.slice(2);

if (cmd === 'stamp') {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const id = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
  fs.writeFileSync(infoFile, `// Written by scripts/live-bundle.mjs before every Android / live-update build. 'dev' = never replaced by a live update.\nexport const BUILD_ID = '${id}';\n`);
  console.log('build id', id);
} else if (cmd === 'pack') {
  if (!outDir || !minVc) throw new Error('usage: pack <outDir> <minVersionCode> [note]');
  const id = /BUILD_ID = '([^']+)'/.exec(fs.readFileSync(infoFile, 'utf8'))[1];
  if (id === 'dev') throw new Error('run "stamp" and build first');
  const www = path.join(root, 'www');
  if (!fs.readFileSync(path.join(www, 'index.html'), 'utf8')) throw new Error('www/index.html missing');
  const built = fs.readdirSync(www).filter((f) => f.endsWith('.js')).some((f) => fs.readFileSync(path.join(www, f), 'utf8').includes(id));
  if (!built) throw new Error(`www/ was not built with id ${id}`);
  if (fs.readdirSync(www).some((f) => f.endsWith('.js') && fs.readFileSync(path.join(www, f), 'utf8').includes('localhost:54321'))) {
    console.log('note: this bundle talks to the TEST database (development build)');
  }
  fs.mkdirSync(outDir, { recursive: true });
  for (const f of fs.readdirSync(outDir)) if (/^bundle-.*\.zip$/.test(f)) fs.rmSync(path.join(outDir, f));
  const zip = path.join(outDir, `bundle-${id}.zip`);
  // index.html at the top of the zip (Windows tar writes real zip files with -a)
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'tar.exe') : 'tar';
  execFileSync(tar, ['-a', '-c', '-f', path.resolve(zip), ...fs.readdirSync(www)], { cwd: www });
  const checksum = createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
  const info = { id, url: path.basename(zip), checksum, minVersionCode: Number(minVc), note: note || undefined, published: new Date().toISOString() };
  fs.writeFileSync(path.join(outDir, 'bundle.json'), JSON.stringify(info, null, 2));
  console.log(`bundle ${id}: ${(fs.statSync(zip).size / 1e6).toFixed(1)} MB, for APK versionCode ≥ ${minVc}`);
} else {
  console.log('usage: node scripts/live-bundle.mjs stamp | pack <outDir> <minVersionCode> [note]');
}

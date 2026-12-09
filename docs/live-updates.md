# Live updates (Android app, no new APK)

From Android **2.8** (versionCode 20) the app checks the website for new screens when it opens
(and when it comes back after 10+ minutes), downloads them in the background, and uses them from
the next start – or straight away when the person taps **Restart now** on the banner.

Files on the website: `download/live/bundle.json` + `download/live/bundle-<id>.zip`.

## Publish an update (screens / logic only)

```bash
cd app
node scripts/live-bundle.mjs stamp
LIVE=1 MSYS_NO_PATHCONV=1 npx ng build --configuration android
node scripts/live-bundle.mjs pack <gh-pages>/download/live 20 "what is new"
# commit + push gh-pages; also publish the website as usual; commit src/app/core/build-info.ts
```

`20` = the oldest APK versionCode these screens work with. Raise it (and publish a new APK) when a
change needs a new native part (a new Capacitor plugin, a change in `android/`, `capacitor.config.ts`).

## Safety

- The zip is checked with SHA-256 before it is used.
- If new screens do not start within 15 s, the phone goes back to the screens inside the APK and
  never tries that bundle again.
- A newer APK always wins: after installing an APK, older downloaded screens are dropped.
- The Me page shows `App android 2.8 (20) · screens <id>` – the id tells which screens a phone runs.
- Debug / TEST builds show `screens dev` and never update from the website; test with
  `device-tests/live-server.mjs` + `device-tests/live-update-on-phone.mjs`.

## Keep 404.html
After copying webout into the gh-pages clone, run `cp index.html 404.html` there. Without it, opening a deep link (e.g. /portal) in a browser shows GitHub 404 (lost once, fixed 2026-12-09).

import { Injectable, signal } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { environment } from '../../environments/environment';
import { BUILD_ID } from './build-info';

/** What the website says the newest screens are (download/live/bundle.json). */
interface LiveInfo { id: string; url: string; checksum: string; minVersionCode: number; note?: string; }

const VC_KEY = 'dbh.live.versionCode';

/**
 * Live updates for the Android app: new screens come from our website, so nobody has to install a new APK.
 * - checks when the app opens and when it comes back after 10+ minutes
 * - downloads in the background, checks the file is complete (SHA-256), then uses it from the next start
 *   (or straight away with "Restart now")
 * - if the new screens fail to start, the phone goes back to the screens inside the APK by itself
 * - only screens built for this APK (minVersionCode) are used; a newer APK always wins over older screens
 */
@Injectable({ providedIn: 'root' })
export class LiveUpdateService {
  /** a newer version is downloaded and waiting */
  readonly waiting = signal<string | null>(null);
  readonly build: string = BUILD_ID;
  private last = 0;
  private busy = false;

  async start() {
    if (!Capacitor.isNativePlatform() || !environment.liveUpdateUrl) return;
    try {
      const { LiveUpdate } = await import('@capawesome/capacitor-live-update');
      await LiveUpdate.ready(); // these screens started fine – no roll-back
      const vc = (await LiveUpdate.getVersionCode()).versionCode;
      const current = (await LiveUpdate.getCurrentBundle()).bundleId;
      // a new APK was installed after these live screens were downloaded: the APK's own screens are newer
      if (current && localStorage.getItem(VC_KEY) !== vc) {
        await LiveUpdate.reset();
        await LiveUpdate.reload();
        return;
      }
      void this.check();
      const { App } = await import('@capacitor/app');
      void App.addListener('resume', () => { if (Date.now() - this.last > 10 * 60_000) void this.check(); });
    } catch (e) {
      console.warn('live update', e);
    }
  }

  /** Look for newer screens; download them for the next start. */
  async check() {
    if (this.busy) return;
    this.busy = true;
    this.last = Date.now();
    try {
      const { LiveUpdate } = await import('@capawesome/capacitor-live-update');
      const res = await fetch(`${environment.liveUpdateUrl}/bundle.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const info = (await res.json()) as LiveInfo;
      const vc = (await LiveUpdate.getVersionCode()).versionCode;
      if (!info?.id || Number(vc) < Number(info.minVersionCode)) return; // needs a newer APK first
      if (this.build === 'dev' || info.id <= this.build) return;        // developer build, or already on these (or newer) screens
      const next = (await LiveUpdate.getNextBundle()).bundleId;
      if (next !== info.id) {
        const have = (await LiveUpdate.getBundles()).bundleIds ?? [];
        if (!have.includes(info.id)) {
          const url = new URL(info.url, `${environment.liveUpdateUrl}/`).toString();
          await LiveUpdate.downloadBundle({ bundleId: info.id, url, checksum: info.checksum });
        }
        await LiveUpdate.setNextBundle({ bundleId: info.id });
        localStorage.setItem(VC_KEY, vc);
      }
      this.waiting.set(info.note || info.id);
    } catch (e) {
      console.warn('live update check', e);
    } finally {
      this.busy = false;
    }
  }

  /** Use the downloaded screens now (whatever is on screen reloads). */
  async restartNow() {
    const { LiveUpdate } = await import('@capawesome/capacitor-live-update');
    await LiveUpdate.reload();
  }
}

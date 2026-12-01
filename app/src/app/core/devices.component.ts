import { Component, effect, inject, input, signal } from '@angular/core';
import { DataService } from './data.service';
import { Ui } from './ui';

/** "Android phone", "iPhone", "Windows computer"… for the sign-in list. */
export function deviceLabel(): string {
  const ua = navigator.userAgent || '';
  const app = typeof window !== 'undefined' && !!(window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();
  const os = /Android/i.test(ua) ? 'Android phone' : /iPhone|iPad|iPod/i.test(ua) ? 'iPhone' : /Windows/i.test(ua) ? 'Windows computer' : /Mac OS X|Macintosh/i.test(ua) ? 'Mac' : /Linux/i.test(ua) ? 'Linux computer' : 'Device';
  return app ? `${os} (app)` : `${os} (browser)`;
}

interface Session { id: string; device: string; since: string; last_seen: string | null; current: boolean }

/** Where you're signed in: every device with a live sign-in, and a button to sign any other one out. */
@Component({
  selector: 'app-devices',
  template: `
    <div class="dev-box" data-testid="devices">
      <div class="dev-h">Where you're signed in</div>
      @for (s of list(); track s.id) {
        <div class="dev-row" data-testid="device-row" [attr.data-current]="s.current">
          <div class="dev-who">
            <b>{{ s.device }}</b>@if (s.current) { <span class="dev-this"> · this device</span> }
            <div class="dev-sub">Signed in {{ when(s.since) }}</div>
          </div>
          @if (!s.current) { <button type="button" class="dev-out" (click)="out(s)" data-testid="device-out">Sign out</button> }
        </div>
      } @empty { <div class="dev-sub">Nothing to show.</div> }
    </div>
  `,
  styles: [`
    .dev-box { margin-top: 18px; padding: 14px; border-radius: 14px; border: 1px solid rgba(128,128,128,.28); background: rgba(255,255,255,.55); }
    .dev-h { font-weight: 700; margin-bottom: 8px; }
    .dev-row { display: flex; align-items: center; gap: 10px; padding: 8px 0; border-top: 1px solid rgba(128,128,128,.18); }
    .dev-row:first-of-type { border-top: 0; }
    .dev-who { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .dev-this { color: #1e6b34; font-weight: 600; }
    .dev-sub { font-size: .8rem; opacity: .7; }
    .dev-out { border: 1px solid #a02828; color: #a02828; background: transparent; border-radius: 999px; padding: 6px 12px; font-weight: 600; }
  `],
})
export class DevicesComponent {
  private data = inject(DataService);
  private ui = inject(Ui);
  readonly kind = input.required<'staff' | 'client'>();
  readonly token = input<string | null>(null);
  readonly list = signal<Session[]>([]);

  private readonly load = effect(() => {
    const t = this.token();
    if (t) void this.refresh(t);
  });
  private async refresh(t: string) {
    try {
      this.list.set(await this.data.rpc<Session[]>('my_sessions', { p_kind: this.kind(), p_token: t }));
    } catch { /* offline: keep what we have */ }
  }
  when(iso: string) {
    const d = new Date(iso);
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  }
  async out(s: Session) {
    try {
      await this.data.rpc('sign_out_session', { p_kind: this.kind(), p_token: this.token(), p_id: s.id });
      this.ui.toast('Signed out of ' + s.device);
      await this.refresh(this.token()!);
    } catch (e) {
      this.ui.error(e);
    }
  }
}

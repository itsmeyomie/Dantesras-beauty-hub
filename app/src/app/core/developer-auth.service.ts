import { Injectable, computed, inject, signal } from '@angular/core';
import { DataService } from './data.service';

/**
 * The developer's own sign-in – not a staff account. Kept only in the private "developers"
 * table, with its own session and its own key in storage, so nothing the owner does to staff
 * ever touches it, and nothing here ever shows up in the Team screen.
 */
const TOKEN_KEY = 'dbh.dev.token';
const read = () => { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } };
const write = (v: string | null) => { try { v ? localStorage.setItem(TOKEN_KEY, v) : localStorage.removeItem(TOKEN_KEY); } catch { /* private mode */ } };

@Injectable({ providedIn: 'root' })
export class DeveloperAuthService {
  private data = inject(DataService);
  readonly token = signal<string | null>(read());
  readonly email = signal<string | null>(null);
  readonly signedIn = computed(() => !!this.token());

  async login(email: string, password: string): Promise<void> {
    const r = await this.data.rpc<{ ok: boolean; error?: string; token?: string; email?: string }>('developer_login', {
      p_email: email.trim(), p_password: password,
    });
    if (!r.ok || !r.token) throw new Error(r.error || 'Wrong email or password');
    this.token.set(r.token);
    write(r.token);
    this.email.set(r.email ?? email.trim());
  }
  async logout() {
    const t = this.token();
    this.token.set(null);
    this.email.set(null);
    write(null);
    if (t) await this.data.rpc('developer_logout', { p_token: t }).catch(() => undefined);
  }
  async setPassword(newPassword: string) {
    await this.authed<void>('developer_set_password', { p_new: newPassword });
  }
  /** Any dev_… function: the database checks every call is really the developer. */
  async authed<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
    try {
      return await this.data.rpc<T>(fn, { p_token: this.token(), ...args });
    } catch (e) {
      const msg = String(e instanceof Error ? e.message : e);
      if (msg.includes('DEV_SESSION')) { this.token.set(null); this.email.set(null); write(null); }
      throw new Error(msg.replace(/^DEV_SESSION:\s*/, ''));
    }
  }
}

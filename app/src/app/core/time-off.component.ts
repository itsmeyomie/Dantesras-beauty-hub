import { Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DataService } from './data.service';
import { Ui } from './ui';

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });
const fmt = (iso: string) => new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' });
/** a Kenya time today (HH:MM) as a timestamp for the database */
const todayAt = (t: string) => `${today()}T${t}:00+03:00`;

/** When one person is not working: Away for a few hours, an emergency, or days off. Back to work ends either. */
@Component({
  selector: 'app-time-off',
  imports: [FormsModule],
  template: `
    <div class="to-box" data-testid="time-off">
      <div class="to-h">{{ self() ? 'Away or off' : 'Away or off' }}</div>

      @for (a of myAway(); track a.id) {
        <div class="to-row away" data-testid="away-row">
          <div class="to-who"><b>{{ a.emergency ? 'Left – emergency' : 'Away ' + hhmm(a.starts_at) + ' – ' + hhmm(a.ends_at) }}</b>
            @if (a.note) { <div class="to-sub">{{ a.note }}</div> }</div>
          <button type="button" class="to-back" (click)="awayBack(a.id)" data-testid="away-back">Back to work</button>
        </div>
      }

      <div class="to-sec">Away for a few hours</div>
      <button type="button" class="to-emg" (click)="emergency()" [disabled]="busy()" data-testid="away-emergency">Leaving now – emergency</button>
      <div class="to-two">
        <label class="to-f"><span>Leave at (empty = now)</span><input class="p-input" type="time" [(ngModel)]="awayFrom" data-testid="away-from" /></label>
        <label class="to-f"><span>Back at</span><input class="p-input" type="time" [(ngModel)]="awayTo" data-testid="away-to" /></label>
      </div>
      <label class="to-f"><span>Note (optional)</span><input class="p-input" [(ngModel)]="awayNote" placeholder="Bank, school pickup, unwell" data-testid="away-note" /></label>
      @if (awayError()) { <div class="p-error" data-testid="away-error">{{ awayError() }}</div> }
      <button type="button" class="p-btn block" (click)="saveAway()" [disabled]="busy()" data-testid="away-save">{{ self() ? 'Mark me away' : 'Mark away' }}</button>

      <div class="to-sec">Days off</div>
      @for (o of mine(); track o.id) {
        <div class="to-row" data-testid="off-row">
          <div class="to-who"><b>{{ fmt(o.from_date) }}{{ o.to_date !== o.from_date ? ' – ' + fmt(o.to_date) : '' }}</b>
            @if (o.note) { <div class="to-sub">{{ o.note }}</div> }
            @if (editing() === o.id) {
              <div class="to-edit"><input class="p-input" type="date" [min]="o.from_date > min ? o.from_date : min" [(ngModel)]="newTo" data-testid="off-newto" />
                <button type="button" class="to-back" (click)="saveTo(o.id)" data-testid="off-update">Save</button></div>
            }</div>
          <div class="to-btns">
            @if (o.from_date <= min && o.to_date >= min) { <button type="button" class="to-back" (click)="offBack(o.id)" data-testid="off-back">Back to work</button> }
            <button type="button" class="to-link" (click)="edit(o.id, o.to_date)" data-testid="off-edit">Change last day</button>
            <button type="button" class="to-del" (click)="remove(o.id)" data-testid="off-remove">Remove</button>
          </div>
        </div>
      } @empty { <div class="to-sub">No days off coming up.</div> }
      <div class="to-form">
        <label class="to-f"><span>First day off</span><input class="p-input" type="date" [min]="min" [(ngModel)]="from" data-testid="off-from" /></label>
        <label class="to-f"><span>Last day off (same day if empty)</span><input class="p-input" type="date" [min]="from || min" [(ngModel)]="to" data-testid="off-to" /></label>
        <label class="to-f"><span>Note (optional)</span><input class="p-input" [(ngModel)]="note" placeholder="Sick, family, leave" data-testid="off-note" /></label>
        @if (error()) { <div class="p-error" data-testid="off-error">{{ error() }}</div> }
        <button type="button" class="p-btn block" (click)="save()" [disabled]="busy()" data-testid="off-save">{{ self() ? "Mark me off" : 'Mark off' }}</button>
      </div>
    </div>
  `,
  styles: [`
    .to-box { margin-top: 18px; padding: 14px; border-radius: 14px; border: 1px solid rgba(128,128,128,.28); background: rgba(255,255,255,.55); }
    .to-h { font-weight: 700; margin-bottom: 8px; }
    .to-sec { font-weight: 700; margin: 16px 0 8px; padding-top: 12px; border-top: 1px solid rgba(128,128,128,.18); }
    .to-row { display: flex; align-items: center; gap: 10px; padding: 8px 0; border-top: 1px solid rgba(128,128,128,.18); }
    .to-row.away { background: rgba(201,162,39,.12); border-radius: 10px; padding: 8px 10px; border-top: 0; margin-bottom: 6px; }
    .to-who { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .to-sub { font-size: .8rem; opacity: .7; }
    .to-btns { display: flex; flex-direction: column; gap: 6px; align-items: flex-end; }
    .to-del { border: 1px solid #a02828; color: #a02828; background: transparent; border-radius: 999px; padding: 6px 12px; font-weight: 600; }
    .to-back { border: 1px solid #1e6b34; color: #1e6b34; background: transparent; border-radius: 999px; padding: 6px 12px; font-weight: 600; }
    .to-link { border: 0; background: transparent; color: inherit; text-decoration: underline; padding: 2px 4px; font-size: .8rem; }
    .to-emg { width: 100%; margin-bottom: 10px; border: 1px solid #a02828; color: #a02828; background: transparent; border-radius: 12px; padding: 10px; font-weight: 700; }
    .to-two { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .to-edit { display: flex; gap: 8px; align-items: center; margin-top: 6px; }
    .to-form { margin-top: 10px; border-top: 1px solid rgba(128,128,128,.18); padding-top: 10px; }
    .to-f { display: block; margin-bottom: 8px; min-width: 0; }
    .to-f > span { display: block; font-size: .8rem; opacity: .75; margin-bottom: 3px; }
  `],
})
export class TimeOffComponent {
  private data = inject(DataService);
  private ui = inject(Ui);
  /** whose time this is */
  readonly staffId = input.required<string>();
  /** true on my own profile (wording only) */
  readonly self = input(true);
  readonly mine = computed(() => this.data.staffOff().filter((o) => o.staff_id === this.staffId()));
  readonly myAway = computed(() => this.data.staffAway().filter((a) => a.staff_id === this.staffId()));
  readonly busy = signal(false);
  readonly error = signal('');
  readonly awayError = signal('');
  readonly editing = signal<string | null>(null);
  min = today();
  from = '';
  to = '';
  note = '';
  awayFrom = '';
  awayTo = '';
  awayNote = '';
  newTo = '';
  fmt = fmt;
  hhmm = hhmm;

  // ----- days off -----
  async save() {
    this.error.set('');
    if (!this.from) return this.error.set('Choose the first day you are off');
    this.busy.set(true);
    try {
      const r = await this.data.markOff(this.staffId(), this.from, this.to || this.from, this.note.trim());
      this.ui.toast(r.bookings > 0 ? `Marked off. ${r.bookings} booking${r.bookings === 1 ? '' : 's'} on those days need moving` : 'Marked off');
      this.from = this.to = this.note = '';
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.busy.set(false);
    }
  }
  async remove(id: string) {
    try {
      await this.data.removeOff(id);
      this.ui.toast('Day off removed');
    } catch (e) {
      this.ui.error(e);
    }
  }
  async offBack(id: string) {
    try {
      await this.data.offBack(id);
      this.ui.toast('Back to work from today');
    } catch (e) {
      this.ui.error(e);
    }
  }
  edit(id: string, to: string) {
    this.newTo = to;
    this.editing.set(this.editing() === id ? null : id);
  }
  async saveTo(id: string) {
    try {
      await this.data.offUpdate(id, this.newTo, '');
      this.editing.set(null);
      this.ui.toast('Last day changed');
    } catch (e) {
      this.ui.error(e);
    }
  }

  // ----- away for a few hours / emergency -----
  /** a client in the chair: ask before she goes */
  private async chairOk(): Promise<boolean> {
    try {
      const names = await this.data.awayCheck(this.staffId());
      if (!names.length) return true;
      return await this.ui.confirm('A client is in the chair', `${names.join(' and ')} ${names.length > 1 ? 'are' : 'is'} still with ${this.self() ? 'you' : 'her'}. Finish the checkout first.`, 'Go away anyway');
    } catch {
      return true;
    }
  }
  async saveAway() {
    this.awayError.set('');
    if (!this.awayTo) return this.awayError.set('Choose the time you will be back');
    if (this.awayFrom && this.awayTo <= this.awayFrom) return this.awayError.set('Back at must be after the time you leave');
    if (!(await this.chairOk())) return;
    this.busy.set(true);
    try {
      const r = await this.data.markAway(this.staffId(), this.awayFrom ? todayAt(this.awayFrom) : null, todayAt(this.awayTo), this.awayNote.trim(), false);
      this.ui.toast(r.bookings > 0 ? `Marked away. ${r.bookings} booking${r.bookings === 1 ? '' : 's'} in that time need moving` : 'Marked away');
      this.awayFrom = this.awayTo = this.awayNote = '';
    } catch (e) {
      this.awayError.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.busy.set(false);
    }
  }
  async emergency() {
    this.awayError.set('');
    if (!(await this.ui.confirm('Leaving now?', `${this.self() ? "You'll" : "She'll"} show as away for the rest of today and the owner is told.`, 'Yes, leaving'))) return;
    if (!(await this.chairOk())) return;
    this.busy.set(true);
    try {
      const r = await this.data.markAway(this.staffId(), null, null, this.awayNote.trim() || 'Emergency', true);
      this.ui.toast(r.bookings > 0 ? `Marked as left. ${r.bookings} booking${r.bookings === 1 ? '' : 's'} need moving` : 'Marked as left for the day');
      this.awayNote = '';
    } catch (e) {
      this.awayError.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.busy.set(false);
    }
  }
  async awayBack(id: string) {
    try {
      await this.data.awayBack(id);
      this.ui.toast('Back to work');
    } catch (e) {
      this.ui.error(e);
    }
  }
}

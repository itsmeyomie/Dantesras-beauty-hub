import { DatePipe } from '@angular/common';
import { Component, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { IonButton, IonButtons, IonContent, IonHeader, IonModal, IonTitle, IonToolbar } from '@ionic/angular';
import { DataService } from './data.service';
import { Ui } from './ui';

interface DateInfo {
  can_change: boolean; reason?: string; sold_at?: string; today?: string; client?: string;
  history?: { old: string; new: string; reason: string; by: string; at: string }[];
}
const addDays = (iso: string, n: number) => {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/**
 * A late entry: put the sale on the day it really happened. Only the owner, and staff the owner allows, can open it.
 * The time of day stays; the sale, its payments and everyone's commission move to that day. A reason is required.
 */
@Component({
  selector: 'app-sale-date-sheet',
  imports: [DatePipe, FormsModule, IonModal, IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonContent],
  template: `
    <ion-modal [isOpen]="!!saleId()" (didDismiss)="closed.emit()">
      <ng-template>
        <ion-header><ion-toolbar>
          <ion-title>Change sale date</ion-title>
          <ion-buttons slot="end"><ion-button (click)="closed.emit()" data-testid="sd-close">Close</ion-button></ion-buttons>
        </ion-toolbar></ion-header>
        <ion-content class="ion-padding">
          @if (info(); as i) {
            @if (!i.can_change) {
              <p data-testid="sd-denied">{{ i.reason || 'Only the owner, or someone the owner allows, can change the date of a sale.' }}</p>
            } @else {
              <p class="muted small" style="margin:0 0 10px">{{ i.client }} · now on <b data-testid="sd-current">{{ i.sold_at | date: 'EEE d MMM, HH:mm' }}</b>.
                Choose the day it really happened. The time stays the same, and the sale, its payments and the pay move with it.</p>
              <label class="sd-f"><span>Day it happened</span>
                <input class="sd-in" type="date" [min]="min()" [max]="i.today" [(ngModel)]="day" data-testid="sd-date" /></label>
              <label class="sd-f"><span>Reason (required)</span>
                <input class="sd-in" [(ngModel)]="reason" placeholder="e.g. forgot to check out yesterday" data-testid="sd-reason" /></label>
              @if (error()) { <div class="sd-err" data-testid="sd-error">{{ error() }}</div> }
              <ion-button expand="block" (click)="save()" [disabled]="busy()" data-testid="sd-save">Move the sale to this day</ion-button>
              @if (i.history?.length) {
                <div class="sd-h">Earlier changes</div>
                @for (h of i.history; track $index) {
                  <div class="sd-line" data-testid="sd-history">{{ h.old | date: 'd MMM' }} → {{ h.new | date: 'd MMM' }} · {{ h.reason }} <span class="muted">({{ h.by }}, {{ h.at | date: 'd MMM, HH:mm' }})</span></div>
                }
              }
            }
          } @else { <p class="muted">Loading…</p> }
        </ion-content>
      </ng-template>
    </ion-modal>
  `,
  styles: [`
    .sd-f { display: block; margin-bottom: 10px; }
    .sd-f > span { display: block; font-size: .85rem; opacity: .75; margin-bottom: 3px; }
    .sd-in { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(128,128,128,.35); font: inherit; background: #fff; }
    .sd-err { color: #a02828; margin: 0 0 8px; }
    .sd-h { font-weight: 700; margin: 18px 0 6px; }
    .sd-line { font-size: .85rem; padding: 6px 0; border-top: 1px solid rgba(128,128,128,.18); overflow-wrap: anywhere; }
  `],
})
export class SaleDateSheetComponent {
  private data = inject(DataService);
  private ui = inject(Ui);
  /** the sale to move; empty closes the sheet */
  readonly saleId = input<string | null>(null);
  readonly closed = output<void>();
  readonly saved = output<void>();
  readonly info = signal<DateInfo | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  day = '';
  reason = '';

  private readonly load = effect(() => {
    const id = this.saleId();
    this.info.set(null);
    this.error.set('');
    this.reason = '';
    this.day = '';
    if (id) void this.open(id);
  });
  private async open(id: string) {
    try {
      const i = await this.data.rpc<DateInfo>('sale_date_get', { p_sale: id });
      this.day = i.today ? addDays(i.today, -1) : '';
      this.info.set(i);
    } catch (e) {
      this.ui.error(e);
      this.closed.emit();
    }
  }
  min() {
    const t = this.info()?.today;
    return t ? addDays(t, -31) : '';
  }
  async save() {
    this.error.set('');
    if (!this.day) return this.error.set('Choose the day');
    if (!this.reason.trim()) return this.error.set('Give a reason for the change');
    this.busy.set(true);
    try {
      await this.data.rpc('sale_date_set', { p_sale: this.saleId(), p_date: this.day, p_reason: this.reason.trim() });
      this.ui.toast('Sale moved to that day');
      this.saved.emit();
      this.closed.emit();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.busy.set(false);
    }
  }
}

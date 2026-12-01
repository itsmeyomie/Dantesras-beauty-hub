import { DatePipe } from '@angular/common';
import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { IonButton, IonButtons, IonContent, IonHeader, IonModal, IonTitle, IonToolbar } from '@ionic/angular';
import { DataService } from './data.service';
import { KshPipe, Ui } from './ui';

interface EditPerson { id: string; name: string; part: string; amount: number }
interface EditInfo {
  can_edit: boolean; reason?: string; services?: number; salon_fee?: number; client?: string; people?: EditPerson[];
  history?: { who: string; old: number; new: number; reason: string; at: string; by: string }[];
}

/**
 * Put a mistake right after the sale: change each person's amount and the salon amount, give a reason.
 * Only the person who checked the sale out, and the owner, can open it. The owner amount is the rest.
 */
@Component({
  selector: 'app-pay-edit-sheet',
  imports: [DatePipe, FormsModule, KshPipe, IonModal, IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonContent],
  template: `
    <ion-modal [isOpen]="!!saleId()" (didDismiss)="closed.emit()">
      <ng-template>
        <ion-header><ion-toolbar>
          <ion-title>Edit amounts</ion-title>
          <ion-buttons slot="end"><ion-button (click)="closed.emit()" data-testid="pe-close">Close</ion-button></ion-buttons>
        </ion-toolbar></ion-header>
        <ion-content class="ion-padding">
          @if (info(); as i) {
            @if (!i.can_edit) {
              <p data-testid="pe-denied">{{ i.reason || 'Only the person who checked this sale out, or the owner, can change the amounts.' }}</p>
            } @else {
              <p class="muted small" style="margin:0 0 10px">{{ i.client }} · services {{ i.services | ksh }}. Type what each person gets; the owner amount is the rest.</p>
              @for (p of people(); track p.id) {
                <label class="pe-f"><span>{{ label(p) }}</span>
                  <input class="pe-in" type="number" min="0" inputmode="decimal" [(ngModel)]="amounts[p.id]" [attr.data-testid]="'pe-person-' + p.id" /></label>
              }
              <label class="pe-f"><span>Salon (KSh)</span>
                <input class="pe-in" type="number" min="0" inputmode="decimal" [(ngModel)]="salon" data-testid="pe-salon" /></label>
              <div class="pe-owner"><span>Owner (the rest)</span><b data-testid="pe-owner">{{ rest() | ksh }}</b></div>
              <label class="pe-f"><span>Reason for the change (required)</span>
                <input class="pe-in" [(ngModel)]="reason" placeholder="e.g. typed 5000 instead of 500" data-testid="pe-reason" /></label>
              @if (error()) { <div class="pe-err" data-testid="pe-error">{{ error() }}</div> }
              <ion-button expand="block" (click)="save()" [disabled]="busy()" data-testid="pe-save">Save the change</ion-button>
              @if (i.history?.length) {
                <div class="pe-h">Earlier changes</div>
                @for (h of i.history; track $index) {
                  <div class="pe-line" data-testid="pe-history">{{ h.at | date: 'd MMM, HH:mm' }} · {{ h.who }}: {{ h.old | ksh }} → {{ h.new | ksh }} · {{ h.reason }} <span class="muted">({{ h.by }})</span></div>
                }
              }
            }
          } @else { <p class="muted">Loading…</p> }
        </ion-content>
      </ng-template>
    </ion-modal>
  `,
  styles: [`
    .pe-f { display: block; margin-bottom: 10px; }
    .pe-f > span { display: block; font-size: .85rem; opacity: .75; margin-bottom: 3px; }
    .pe-in { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(128,128,128,.35); font: inherit; background: #fff; }
    .pe-owner { display: flex; justify-content: space-between; padding: 10px 12px; border-radius: 10px; background: rgba(128,128,128,.12); margin: 4px 0 12px; }
    .pe-err { color: #a02828; margin: 0 0 8px; }
    .pe-h { font-weight: 700; margin: 18px 0 6px; }
    .pe-line { font-size: .85rem; padding: 6px 0; border-top: 1px solid rgba(128,128,128,.18); overflow-wrap: anywhere; }
  `],
})
export class PayEditSheetComponent {
  private data = inject(DataService);
  private ui = inject(Ui);
  /** the sale to edit; empty closes the sheet */
  readonly saleId = input<string | null>(null);
  readonly closed = output<void>();
  readonly saved = output<void>();
  readonly info = signal<EditInfo | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  amounts: Record<string, number | null> = {};
  salon: number | null = 0;
  reason = '';

  readonly people = computed(() => this.info()?.people ?? []);
  private readonly load = effect(() => {
    const id = this.saleId();
    this.info.set(null);
    this.error.set('');
    this.reason = '';
    if (id) void this.open(id);
  });
  private async open(id: string) {
    try {
      const i = await this.data.rpc<EditInfo>('sale_pay_get', { p_sale: id });
      this.amounts = Object.fromEntries((i.people ?? []).map((p) => [p.id, Number(p.amount)]));
      this.salon = Number(i.salon_fee ?? 0);
      this.info.set(i);
    } catch (e) {
      this.ui.error(e);
      this.closed.emit();
    }
  }
  label(p: EditPerson) {
    return `${p.name} – ${p.part === 'finisher' ? 'finisher' : 'stylist'} (KSh)`;
  }
  /** services − salon − everyone's amounts (products' pay is inside each amount) */
  rest() {
    const sum = this.people().reduce((a, p) => a + Number(this.amounts[p.id] ?? 0), 0);
    return Math.round((Number(this.info()?.services ?? 0) - Number(this.salon ?? 0) - sum) * 100) / 100;
  }
  async save() {
    this.error.set('');
    if (!this.reason.trim()) return this.error.set('Give a reason for the change');
    if (this.rest() < 0) return this.error.set('The amounts are more than the services');
    this.busy.set(true);
    try {
      const r = await this.data.rpc<{ changed: number }>('sale_pay_edit', {
        p_sale: this.saleId(),
        p: { salon_fee: Number(this.salon ?? 0), people: Object.fromEntries(this.people().map((p) => [p.id, Number(this.amounts[p.id] ?? 0)])), reason: this.reason.trim() },
      });
      this.ui.toast(r.changed ? 'Amounts changed' : 'Saved – nobody\'s pay changed');
      this.saved.emit();
      this.closed.emit();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.busy.set(false);
    }
  }
}

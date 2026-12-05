import { DatePipe } from '@angular/common';
import { Component, effect, inject, input, output, signal } from '@angular/core';
import { IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonModal, IonTitle, IonToolbar } from '@ionic/angular';
import { addIcons } from 'ionicons';
import { documentTextOutline, logoWhatsapp, printOutline } from 'ionicons/icons';
import { DataService } from './data.service';
import { methodLabel } from './models';
import { Receipt, SALON, printReceipt, savePdf, sendWhatsApp } from './receipt';
import { KshPipe, Ui } from './ui';
import { PayEditSheetComponent } from './pay-edit-sheet.component';
import { SaleDateSheetComponent } from './sale-date-sheet.component';

/** A sale's receipt in a pop-up: preview plus PDF, WhatsApp and Print. Open it with [saleId]; empty closes it. */
@Component({
  selector: 'app-receipt-sheet',
  imports: [DatePipe, KshPipe, IonModal, IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonContent, IonIcon, PayEditSheetComponent, SaleDateSheetComponent],
  template: `
    <ion-modal [isOpen]="!!saleId()" (didDismiss)="closed.emit()">
      <ng-template>
        <ion-header><ion-toolbar>
          <ion-title>Receipt</ion-title>
          <ion-buttons slot="end"><ion-button (click)="closed.emit()" data-testid="receipt-close">Close</ion-button></ion-buttons>
        </ion-toolbar></ion-header>
        <ion-content class="ion-padding">
          @if (r(); as r) {
            <div class="rc" data-testid="receipt">
              <div class="c"><b class="nm">{{ salon.name }}</b><br><span class="s">{{ salon.place }}</span></div>
              <div class="c no"><b data-testid="receipt-no">Receipt {{ r.receipt_no }}</b><br><span class="s">{{ r.sold_at | date: 'd MMM y, HH:mm' }}</span></div>
              @if (r.status === 'void') { <div class="c void">VOID – {{ r.void_reason }}</div> }
              <hr>
              <div class="ln"><span>Client</span><span data-testid="receipt-client">{{ r.client }}</span></div>
              @if (r.served_by.length) {
                <div class="ln"><span>Served by</span><span data-testid="receipt-served">{{ served(r) }}</span></div>
              }
              <hr>
              @for (i of r.items; track $index) {
                <div class="ln" data-testid="receipt-item"><span>{{ i.name }}{{ i.qty != 1 ? ' ×' + i.qty : '' }}</span><span>{{ i.line_total | ksh }}</span></div>
              }
              <hr>
              <div class="ln"><span>Subtotal</span><span>{{ r.subtotal | ksh }}</span></div>
              @if (r.discount > 0) { <div class="ln"><span>Discount</span><span>− {{ r.discount | ksh }}</span></div> }
              @if (r.transport_fee > 0) { <div class="ln"><span>Transport (home service)</span><span>{{ r.transport_fee | ksh }}</span></div> }
              <div class="ln b"><span>TOTAL</span><span data-testid="receipt-total">{{ r.total | ksh }}</span></div>
              <hr>
              @for (p of r.payments; track $index) {
                <div class="ln"><span>{{ p.kind === 'deposit' ? 'Deposit · ' : p.kind === 'debt' ? 'Paid later · ' : '' }}{{ label(p.method) }}{{ p.mpesa_ref ? ' (…' + p.mpesa_ref + ')' : '' }}</span><span>{{ p.amount | ksh }}</span></div>
              }
              <div class="ln b"><span>Paid</span><span data-testid="receipt-paid">{{ r.paid | ksh }}</span></div>
              @if (r.balance > 0) { <div class="ln b due"><span>Balance to pay</span><span>{{ r.balance | ksh }}</span></div> }
              <hr>
              <div class="c s">{{ salon.thanks }}</div>
            </div>
            <div class="acts">
              <ion-button expand="block" (click)="pdf(r)" [disabled]="busy()" data-testid="receipt-pdf"><ion-icon slot="start" name="document-text-outline"></ion-icon>PDF</ion-button>
              <ion-button expand="block" color="success" (click)="wa(r)" [disabled]="busy()" data-testid="receipt-whatsapp"><ion-icon slot="start" name="logo-whatsapp"></ion-icon>WhatsApp</ion-button>
              <ion-button expand="block" fill="outline" (click)="print(r)" [disabled]="busy()" data-testid="receipt-print"><ion-icon slot="start" name="print-outline"></ion-icon>Print</ion-button>
              @if (r.status !== 'void') { <ion-button expand="block" fill="clear" (click)="editPay.set(r.id)" data-testid="receipt-edit-pay">Edit amounts (fix a mistake)</ion-button> }
              @if (r.status !== 'void' && canDate()) { <ion-button expand="block" fill="clear" (click)="editDate.set(r.id)" data-testid="receipt-change-date">Change sale date (late entry)</ion-button> }
            </div>
            <app-pay-edit-sheet [saleId]="editPay()" (closed)="editPay.set(null)" />
            <app-sale-date-sheet [saleId]="editDate()" (closed)="editDate.set(null)" (saved)="load(r.id)" />
          } @else {
            <p class="muted">Loading the receipt…</p>
          }
        </ion-content>
      </ng-template>
    </ion-modal>
  `,
  styles: `
    .rc { max-width: 340px; margin: 0 auto; background: #fff; border: 1px solid rgba(0,0,0,.1); border-radius: 12px; padding: 16px; font-size: .9rem; color: #161214;
      box-shadow: 0 6px 18px rgba(0,0,0,.06); }
    .c { text-align: center; } .nm { font-size: 1.1rem; } .s { font-size: .78rem; color: #6b6266; } .no { margin-top: 8px; }
    .void { color: #b3261e; font-weight: 700; margin-top: 6px; }
    hr { border: 0; border-top: 1px dashed rgba(0,0,0,.3); margin: 10px 0; }
    .ln { display: flex; justify-content: space-between; gap: 12px; padding: 2px 0; } .ln span:last-child { text-align: right; white-space: nowrap; }
    .ln span:first-child { overflow-wrap: anywhere; }
    .b { font-weight: 700; } .due { color: #7b1e2e; }
    .acts { max-width: 340px; margin: 14px auto 0; display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 6px; }
    .acts ion-button { margin: 0; }
    @media (max-width: 360px) { .acts { grid-template-columns: 1fr; } }
  `,
})
export class ReceiptSheetComponent {
  private data = inject(DataService);
  private ui = inject(Ui);
  readonly saleId = input<string | null>(null);
  readonly closed = output<void>();
  readonly r = signal<Receipt | null>(null);
  readonly busy = signal(false);
  readonly editPay = signal<string | null>(null);
  readonly editDate = signal<string | null>(null);
  readonly canDate = signal(false);
  readonly salon = SALON;
  readonly label = methodLabel;

  constructor() {
    addIcons({ documentTextOutline, logoWhatsapp, printOutline });
    effect(() => {
      const id = this.saleId();
      this.r.set(null);
      if (id) void this.load(id);
    });
  }
  async load(id: string) {
    try {
      this.r.set(await this.data.saleReceipt(id));
      this.canDate.set(await this.data.rpc<{ can_change: boolean }>('sale_date_get', { p_sale: id }).then((i) => i.can_change, () => false));
    } catch (e) {
      this.ui.error(e);
    }
  }
  private async run(fn: () => Promise<unknown>) {
    this.busy.set(true);
    try {
      await fn();
    } catch (e) {
      if (!/cancel/i.test(String((e as Error)?.message ?? e))) this.ui.error(e);
    } finally {
      this.busy.set(false);
    }
  }
  served(r: Receipt) {
    return r.served_by.map((s) => s.name + (s.part === 'finisher' ? ' (finisher)' : '')).join(', ');
  }
  pdf(r: Receipt) { return this.run(() => savePdf(r)); }
  wa(r: Receipt) { return this.run(() => sendWhatsApp(r)); }
  print(r: Receipt) { return this.run(() => printReceipt(r)); }
}

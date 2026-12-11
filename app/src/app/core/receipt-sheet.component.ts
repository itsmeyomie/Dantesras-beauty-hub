import { DatePipe } from '@angular/common';
import { Component, effect, inject, input, output, signal } from '@angular/core';
import { IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonModal, IonTitle, IonToolbar } from '@ionic/angular';
import { addIcons } from 'ionicons';
import { documentTextOutline, logoWhatsapp, printOutline } from 'ionicons/icons';
import { DataService } from './data.service';
import { methodLabel } from './models';
import { Receipt, SALON, printReceipt, savePdf, sendWhatsApp } from './receipt';
import { RECEIPT_STYLES, SITE, brandImages } from './receipt-brand';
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
              <div class="top">
                @if (img().logo) { <img [src]="img().logo" alt="Dantesras logo"> }
                <span class="nm">{{ salon.name }}</span><span class="pl">{{ salon.place }}</span>
              </div>
              <div class="gold"></div>
              <div class="in">
                <div class="c"><div class="ttl">R E C E I P T</div><span class="s" data-testid="receipt-no">No. {{ r.receipt_no }}</span><span class="s"> · {{ r.sold_at | date: 'd MMM y, HH:mm' }}</span></div>
                @if (r.status === 'void') { <div class="c void">VOID – {{ r.void_reason }}</div> }
                <hr>
                <div class="ln"><span>Client</span><span class="b" data-testid="receipt-client">{{ r.client }}</span></div>
                @if (r.served_by.length) {
                  <div class="ln"><span>Served by</span><span data-testid="receipt-served">{{ served(r) }}</span></div>
                }
                <hr>
                <div class="lab">Services</div>
                @for (i of r.items; track $index) {
                  <div class="ln" data-testid="receipt-item"><span>{{ i.name }}{{ i.qty != 1 ? ' ×' + i.qty : '' }}</span><span>{{ i.line_total | ksh }}</span></div>
                }
                <hr>
                <div class="ln"><span>Subtotal</span><span>{{ r.subtotal | ksh }}</span></div>
                @if (r.discount > 0) { <div class="ln"><span>Discount</span><span>− {{ r.discount | ksh }}</span></div> }
                @if (r.transport_fee > 0) { <div class="ln"><span>Transport (home service)</span><span>{{ r.transport_fee | ksh }}</span></div> }
                <div class="tot ln b"><span>TOTAL</span><span data-testid="receipt-total">{{ r.total | ksh }}</span></div>
                <div style="margin-top:6px">
                @for (p of r.payments; track $index) {
                  <div class="ln"><span>{{ p.kind === 'deposit' ? 'Deposit · ' : p.kind === 'debt' ? 'Paid later · ' : '' }}{{ label(p.method) }}{{ p.mpesa_ref ? ' (…' + p.mpesa_ref + ')' : '' }}</span><span>{{ p.amount | ksh }}</span></div>
                }
                </div>
                <div class="ln b"><span>Paid</span><span data-testid="receipt-paid">{{ r.paid | ksh }}</span></div>
                @if (r.balance > 0) { <div class="bal ln"><span>BALANCE TO PAY</span><span class="b">{{ r.balance | ksh }}</span></div> }
                <hr>
                <div class="qr" data-testid="receipt-qr">
                  @if (img().qr) { <img [src]="img().qr" alt="QR code to the Dantesras app"> }
                  <div><b>Scan to book your next visit</b><br>Dantesras Beauty Hub app</div>
                </div>
                <div class="ft"><b>{{ salon.thanks }}</b></div>
              </div>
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
  styles: [RECEIPT_STYLES],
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
  readonly img = signal<{ logo: string | null; qr: string | null }>({ logo: null, qr: null });
  readonly label = methodLabel;

  constructor() {
    addIcons({ documentTextOutline, logoWhatsapp, printOutline });
    void brandImages(SITE).then((i) => this.img.set(i));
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

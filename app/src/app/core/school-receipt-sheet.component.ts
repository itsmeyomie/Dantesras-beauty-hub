import { DatePipe } from '@angular/common';
import { Component, effect, inject, input, output, signal } from '@angular/core';
import { IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonModal, IonTitle, IonToolbar } from '@ionic/angular';
import { addIcons } from 'ionicons';
import { documentTextOutline, logoWhatsapp, printOutline } from 'ionicons/icons';
import { methodLabel } from './models';
import { SALON, SchoolReceipt, offerLine, printSchoolReceipt, saveSchoolPdf, sendSchoolWhatsApp } from './receipt';
import { RECEIPT_STYLES, SCHOOL_SITE, brandImages } from './receipt-brand';
import { KshPipe, Ui } from './ui';

/**
 * A school fee receipt in a pop-up: logo, the courses paid for, the balance that remains, a QR code to the school page,
 * and PDF / WhatsApp / Print. Open it with [paymentId]; empty closes it. [load] fetches it (staff and client use different calls).
 */
@Component({
  selector: 'app-school-receipt-sheet',
  imports: [DatePipe, KshPipe, IonModal, IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonContent, IonIcon],
  template: `
    <ion-modal [isOpen]="!!paymentId()" (didDismiss)="closed.emit()">
      <ng-template>
        <ion-header><ion-toolbar>
          <ion-title>Fee receipt</ion-title>
          <ion-buttons slot="end"><ion-button (click)="closed.emit()" data-testid="srec-close">Close</ion-button></ion-buttons>
        </ion-toolbar></ion-header>
        <ion-content class="ion-padding">
          @if (r(); as r) {
            <div class="rc" data-testid="school-receipt">
              <div class="top">
                @if (img().logo) { <img [src]="img().logo" alt="Dantesras logo"> }
                <span class="nm">{{ salon.name }}</span><span class="pl">{{ salon.place }}</span>
              </div>
              <div class="gold"></div>
              <div class="in">
                <div class="c"><div class="ttl">F E E &nbsp; R E C E I P T</div><span class="s" data-testid="srec-no">No. {{ r.receipt_no }}</span><span class="s"> · {{ r.paid_at | date: 'd MMM y, HH:mm' }}</span></div>
                <hr>
                <div class="ln"><span>Student</span><span class="b" data-testid="srec-name">{{ r.name }}</span></div>
                @if (r.booking_no) { <div class="ln"><span>Booking</span><span>{{ r.booking_no }}</span></div> }
                <hr>
                <div class="lab">{{ r.courses.length > 1 ? 'Courses' : 'Course' }}</div>
                @for (c of r.courses; track $index) {
                  <div class="course" data-testid="srec-course">
                    <div class="ln"><span class="n">{{ c.course }}</span><span class="b">{{ c.paid | ksh }} paid</span></div>
                    <div class="s">Course fee {{ c.course_fee | ksh }}</div>
                    @if (offer(c); as o) { <div class="s" data-testid="srec-offer">{{ o }}</div> }
                    <div class="ln"><span class="s">Balance on this course</span><span class="b" data-testid="srec-course-balance">{{ c.balance | ksh }}</span></div>
                  </div>
                }
                <hr>
                <div class="ln b"><span>Paid today ({{ label(r.method) }}{{ r.mpesa_ref ? ' …' + r.mpesa_ref : '' }})</span><span data-testid="srec-amount">{{ r.amount | ksh }}</span></div>
                <div class="ln"><span>Paid so far{{ r.courses.length > 1 ? ' (all courses)' : '' }}</span><span>{{ r.total_paid | ksh }}</span></div>
                <div class="bal ln"><span>BALANCE REMAINING</span><span class="b" data-testid="srec-balance">{{ r.total_balance | ksh }}</span></div>
                <hr>
                <div class="qr" data-testid="srec-qr">
                  @if (img().qr) { <img [src]="img().qr" alt="QR code to the Dantesras school page"> }
                  <div><b>Scan to open Dantesras</b><br>Hair and Beauty School: see your courses, balance and timetable.</div>
                </div>
                <div class="ft">Booking fee is non-refundable · Keep this receipt<br><b>{{ salon.thanks }}</b></div>
              </div>
            </div>
            <div class="acts">
              <ion-button expand="block" (click)="pdf(r)" [disabled]="busy()" data-testid="srec-pdf"><ion-icon slot="start" name="document-text-outline"></ion-icon>PDF</ion-button>
              <ion-button expand="block" color="success" (click)="wa(r)" [disabled]="busy()" data-testid="srec-whatsapp"><ion-icon slot="start" name="logo-whatsapp"></ion-icon>WhatsApp</ion-button>
              <ion-button expand="block" fill="outline" (click)="print(r)" [disabled]="busy()" data-testid="srec-print"><ion-icon slot="start" name="print-outline"></ion-icon>Print</ion-button>
            </div>
          } @else {
            <p class="muted">Loading the receipt…</p>
          }
        </ion-content>
      </ng-template>
    </ion-modal>
  `,
  styles: [RECEIPT_STYLES],
})
export class SchoolReceiptSheetComponent {
  private ui = inject(Ui);
  readonly paymentId = input<string | null>(null);
  readonly load = input.required<(paymentId: string) => Promise<SchoolReceipt>>();
  readonly closed = output<void>();
  readonly r = signal<SchoolReceipt | null>(null);
  readonly busy = signal(false);
  readonly img = signal<{ logo: string | null; qr: string | null }>({ logo: null, qr: null });
  readonly salon = SALON;
  readonly label = methodLabel;
  readonly offer = offerLine;

  constructor() {
    addIcons({ documentTextOutline, logoWhatsapp, printOutline });
    void brandImages(SCHOOL_SITE).then((i) => this.img.set(i));
    effect(() => {
      const id = this.paymentId();
      this.r.set(null);
      if (id) void this.open(id);
    });
  }
  private async open(id: string) {
    try {
      this.r.set(await this.load()(id));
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
  pdf(r: SchoolReceipt) { return this.run(() => saveSchoolPdf(r)); }
  wa(r: SchoolReceipt) { return this.run(() => sendSchoolWhatsApp(r)); }
  print(r: SchoolReceipt) { return this.run(() => printSchoolReceipt(r)); }
}

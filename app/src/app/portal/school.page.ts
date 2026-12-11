import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { IonContent, IonHeader, IonIcon, IonModal, IonTitle, IonToolbar, ViewDidLeave, ViewWillEnter } from '@ionic/angular';
import { addIcons } from 'ionicons';
import { addOutline, checkmarkOutline, personOutline, ribbonOutline, timeOutline, walletOutline } from 'ionicons/icons';
import { AttendanceListComponent, CourseProgressComponent } from '../core/course-progress.component';
import { AttDay } from '../core/models';
import { SCHOOL_TERMS, SCHOOL_TERMS_TITLE, SCHOOL_TERMS_VERSION } from '../core/school-terms';
import { StkPushComponent } from '../core/stk-push.component';
import { SchoolReceiptRow } from '../core/receipt';
import { SchoolReceiptSheetComponent } from '../core/school-receipt-sheet.component';
import { KshPipe, Ui, ymd } from '../core/ui';
import { PCourse, PortalService, SchoolBooking, SchoolInfo, bookingFee, courseTotal } from './portal.service';
import { PortalTabsComponent } from './portal-tabs.component';
import { OfferBannerComponent } from './offer-banner.component';

const APP_STATUS: Record<string, { label: string; tone: string }> = {
  requested: { label: 'Application received', tone: 'wait' },
  accepted: { label: 'Accepted – welcome!', tone: 'ok' },
  declined: { label: 'Not accepted', tone: 'bad' },
  withdrawn: { label: 'Withdrawn', tone: 'done' },
};
const BOOK_STATUS: Record<string, { label: string; tone: string }> = {
  awaiting_fee: { label: 'Waiting for booking fee', tone: 'wait' },
  held: { label: 'Booked – place held', tone: 'info' },
  accepted: { label: 'Accepted – welcome!', tone: 'ok' },
  declined: { label: 'Not accepted', tone: 'bad' },
  cancelled: { label: 'Cancelled', tone: 'done' },
};

type Step = 'form' | 'pay' | 'done';

@Component({
  selector: 'app-portal-school',
  host: { class: 'portal' },
  imports: [FormsModule, DatePipe, KshPipe, IonHeader, IonToolbar, IonTitle, IonContent, IonIcon, IonModal, StkPushComponent, PortalTabsComponent, CourseProgressComponent, AttendanceListComponent, OfferBannerComponent, SchoolReceiptSheetComponent],
  template: `
    <ion-header><ion-toolbar><ion-title>School</ion-title></ion-toolbar></ion-header>
    <ion-content>
      <div class="p-wrap" [style.padding-bottom]="picked().length ? '96px' : null">
        <section class="p-hero" style="background:linear-gradient(150deg,#1b1028 0%,#3b1d5c 55%,#7b1e2e 120%)">
          <div class="p-row" style="gap:14px;position:relative;z-index:1">
            <img src="assets/school-logo.png" alt="Dantesras Hair and Beauty School" style="width:68px;height:68px;border-radius:18px;background:#fff;object-fit:cover" />
            <div><div class="brand" style="font-size:.8rem">DANTESRAS</div><div class="p-serif" style="font-size:1.25rem;font-weight:700">Hair and Beauty School</div></div>
          </div>
          <p style="margin-top:14px">Hands-on training at the salon, Monday – Friday from 9:00 am. Learn on real clients with your teacher.</p>
        </section>

        <app-offer-banner />

        @if (info(); as s) {
          @if (s.credit > 0) {
            <div class="p-note" data-testid="school-credit">You have <strong>{{ s.credit | ksh }}</strong> from an earlier booking. It counts toward your next booking – you only top up.</div>
          }
          @if (s.enrolments.length) {
            <div class="p-h2">My studies</div>
            @for (e of s.enrolments; track e.id) {
              <div class="p-card" data-testid="enrolment">
                <div class="p-row"><ion-icon name="ribbon-outline" style="font-size:22px;color:var(--p-maroon)"></ion-icon>
                  <div class="p-spacer"><div style="font-weight:700">{{ e.course }}</div>
                    <div class="p-muted p-small">{{ e.name }}</div></div>
                  <span class="p-badge {{ e.status === 'active' ? 'ok' : 'done' }}">{{ e.status }}</span></div>
                <app-course-progress [start]="e.start_date" [finish]="e.finish_date" [phase]="e.phase" [status]="e.status" [att]="e.attendance" [showToday]="true" />
                @if (e.attendance; as a) {
                  @if (a.can_mark) {
                    <button class="p-btn block present-btn" style="margin-top:10px" [disabled]="marking() === e.id" (click)="present(e)" data-testid="present-btn">
                      <ion-icon name="checkmark-outline"></ion-icon>I'm present today</button>
                    <div class="p-muted p-small" style="margin-top:4px;text-align:center">Press any time before 7:00 pm</div>
                  } @else if (e.phase === 'in_progress' && a.today === 'present') {
                    <div class="p-note ok" style="margin-top:10px" data-testid="present-done"><ion-icon name="checkmark-outline" style="vertical-align:-2px"></ion-icon> You are marked present today.</div>
                  } @else if (e.phase === 'in_progress' && a.school_day && a.closed && !a.today) {
                    <div class="p-note" style="margin-top:10px" data-testid="present-closed">Present closes at 7 pm – come back tomorrow.</div>
                  } @else if (e.phase === 'in_progress' && !a.school_day) {
                    <div class="p-note" style="margin-top:10px" data-testid="present-sunday">No school at the weekend – see you on Monday.</div>
                  }
                }
                @if (e.phase && e.phase !== 'upcoming') {
                  <button class="p-link" style="margin-top:8px" (click)="toggleDays(e.id)" data-testid="att-toggle">{{ daysOpen() === e.id ? 'Hide attendance' : 'See attendance' }}</button>
                  @if (daysOpen() === e.id) { <app-attendance-list [days]="days()" /> }
                }
                @if (e.teacher) {
                  <div class="p-muted p-small" style="margin-top:6px" data-testid="enrol-teacher"><ion-icon name="person-outline" style="vertical-align:-2px"></ion-icon> Teacher: {{ e.teacher }}</div>
                }
                <div class="p-divider"></div>
                <div class="p-list-line"><span>Course fee</span><span>{{ e.total_fee + (e.discount || 0) | ksh }}</span></div>
                @if (e.discount > 0) { <div class="p-list-line" data-testid="enrol-discount"><span>Discount</span><span>− {{ e.discount | ksh }}</span></div> }
                @if (e.booking_credit > 0) { <div class="p-list-line"><span>Booking fee paid</span><span>{{ e.booking_credit | ksh }}</span></div> }
                <div class="p-list-line"><span>Paid in total</span><span>{{ e.paid | ksh }}</span></div>
                <div class="p-list-line total"><span>Balance</span><span [style.color]="e.balance > 0 ? 'var(--p-maroon)' : ''" data-testid="balance">{{ e.balance | ksh }}</span></div>
                @if (e.balance > 0) {
                  <button class="p-btn block" style="margin-top:10px" (click)="paying.set(e)"><ion-icon name="wallet-outline"></ion-icon>Pay fees by M-Pesa</button>
                }
              </div>
            }
          }
          @if (s.bookings.length) {
            <div class="p-h2">My bookings</div>
            @for (b of s.bookings; track b.id) {
              <div class="p-card" data-testid="school-booking" [attr.data-no]="b.booking_no">
                <div class="p-row"><div class="p-spacer"><div style="font-weight:700">{{ b.booking_no }} · {{ b.name }}</div>
                  <div class="p-muted p-small">Booked {{ b.created_at | date: 'd MMM' }}{{ b.preferred_start ? ' · wants to start ' + (b.preferred_start | date: 'd MMM') : '' }}</div></div>
                  <span class="p-badge {{ bookStatus(b.status).tone }}" data-testid="book-status">{{ bookStatus(b.status).label }}</span></div>
                <div class="p-divider"></div>
                @for (i of b.items; track i.id) {
                  <div class="p-list-line"><span>{{ i.course }}{{ i.teacher ? ' · ' + i.teacher : '' }}</span><span>{{ i.booking_fee | ksh }}</span></div>
                }
                @if (b.credit_used > 0) { <div class="p-list-line"><span>From an earlier booking</span><span>− {{ b.credit_used | ksh }}</span></div> }
                <div class="p-list-line total"><span>Booking fee paid</span><span data-testid="book-paid">{{ b.paid + b.credit_used | ksh }} of {{ b.fee_total | ksh }}</span></div>
                @if (b.response_note) { <div class="p-appt"><div class="msg" style="flex:1">School: {{ b.response_note }}</div></div> }
                @if ((b.status === 'declined' || b.status === 'cancelled') && b.paid + b.credit_used > 0) {
                  <p class="p-muted p-small" style="margin-top:8px">The booking fee is non-refundable, but it counts when you book again within 3 months.</p>
                }
                @if (b.status === 'awaiting_fee') {
                  <button class="p-btn block" style="margin-top:10px" (click)="payBooking(b)" data-testid="book-pay"><ion-icon name="wallet-outline"></ion-icon>Pay booking fee {{ b.due | ksh }}</button>
                }
                @if (b.status === 'awaiting_fee' || b.status === 'held') {
                  <button class="p-link" (click)="cancelBooking(b)" data-testid="book-cancel">Cancel booking</button>
                }
              </div>
            }
          }
          @if (receipts().length) {
            <div class="p-h2">My receipts</div>
            @for (x of receipts(); track x.id) {
              <div class="p-card" data-testid="my-receipt" [attr.data-no]="x.receipt_no">
                <div class="p-row"><div class="p-spacer"><div style="font-weight:700">{{ x.receipt_no }} · {{ x.label }}</div>
                  <div class="p-muted p-small">{{ x.paid_at | date: 'd MMM y, HH:mm' }}</div></div>
                  <strong>{{ x.amount | ksh }}</strong></div>
                <button class="p-link" (click)="recOpen.set(x.id)" data-testid="my-receipt-open">Open receipt</button>
              </div>
            }
          }
          @if (s.applications.length) {
            <div class="p-h2">My applications</div>
            @for (a of s.applications; track a.id) {
              <div class="p-card" data-testid="application">
                <div class="p-row"><div class="p-spacer"><div style="font-weight:700">{{ a.course }}</div>
                  <div class="p-muted p-small">For {{ a.name }} · sent {{ a.created_at | date: 'd MMM' }}</div></div></div>
                <div style="margin-top:8px"><span class="p-badge {{ appStatus(a.status).tone }}" data-testid="app-status">{{ appStatus(a.status).label }}</span></div>
                @if (a.response_note) { <div class="p-appt"><div class="msg" style="flex:1">School: {{ a.response_note }}</div></div> }
                @if (a.status === 'requested') { <button class="p-link" (click)="withdraw(a.id)">Withdraw application</button> }
              </div>
            }
          }
        }

        <div class="p-h2">Courses</div>
        <p class="p-muted p-small" style="margin:-4px 0 10px">Choose one or more courses. Pay one month's fee for each to hold your place – it counts toward the course fee.</p>
        @for (c of courses(); track c.id) {
          <div class="p-card" data-testid="course" [attr.data-course]="c.name" [style.box-shadow]="isPicked(c) ? 'inset 0 0 0 2px var(--p-maroon)' : null">
            <div class="p-row" style="align-items:flex-start">
              <div class="p-spacer">
                <div class="p-serif" style="font-size:1.15rem;font-weight:700">{{ c.name }} @if (offerOf(c); as o) { <span class="p-offer-tag" data-testid="course-offer">{{ o.pct }}% off</span> }</div>
                <div class="p-muted p-small" style="margin-top:4px"><ion-icon name="time-outline" style="vertical-align:-2px"></ion-icon> {{ c.duration_value }} {{ c.duration_unit }}</div>
              </div>
              <div style="text-align:right">
                <div style="font-weight:700;color:var(--p-maroon)">{{ c.fee | ksh }}{{ c.fee_type === 'monthly' ? '/month' : '' }}</div>
                @if (c.fee_type === 'monthly') { <div class="p-muted p-small">{{ total(c) | ksh }} in total</div> }
              </div>
            </div>
            <div class="p-list-line" style="margin-top:8px"><span class="p-muted">Booking fee (one month)</span><span data-testid="course-booking-fee">{{ fee(c) | ksh }}</span></div>
            <button class="p-btn block {{ isPicked(c) ? '' : 'ghost' }}" style="margin-top:10px" (click)="toggle(c)" data-testid="course-pick">
              <ion-icon [name]="isPicked(c) ? 'checkmark-outline' : 'add-outline'"></ion-icon>{{ isPicked(c) ? 'Added to booking' : 'Add to booking' }}
            </button>
          </div>
        } @empty {
          @for (i of [1, 2, 3]; track i) { <div class="p-skeleton" style="height:140px;margin-bottom:12px"></div> }
        }
        <p class="p-muted p-small p-center">The booking fee is non-refundable, but it counts when you book again within 3 months. The rest of the fees can be paid in instalments by M-Pesa. Bring your ID (or a parent/guardian for under-18s) on the first day.</p>
      </div>

      <!-- booking -->
      <ion-modal [isOpen]="booking()" (didDismiss)="closeBooking()" class="portal">
        <ng-template>
          <ion-header><ion-toolbar><ion-title>Book the school</ion-title>
            <button slot="end" class="p-link" style="padding:8px 14px" (click)="closeBooking()">Close</button></ion-toolbar></ion-header>
          <ion-content class="portal">
            <div class="p-wrap" style="padding-top:12px">
              @if (step() === 'done' && made(); as b) {
                <div class="p-result" data-testid="book-done">
                  <div class="icon"><ion-icon name="checkmark-outline"></ion-icon></div>
                  <h2>Booked successfully</h2>
                  <p><strong data-testid="book-no">{{ b.booking_no }}</strong></p>
                  <p class="p-muted">Your place is held for {{ courseNames(b) }}. The school will confirm your start date – follow it here under My bookings.</p>
                  <button class="p-btn block" (click)="closeBooking()" style="margin-top:12px">Done</button>
                </div>
              } @else if (step() === 'pay' && made(); as b) {
                <div class="p-kicker">{{ b.booking_no }}</div>
                <h2 class="p-h1" style="margin-top:4px">Pay the booking fee</h2>
                <p class="p-muted p-small">{{ courseNames(b) }} – {{ b.due | ksh }} holds your place{{ b.items.length > 1 ? 's' : '' }}.</p>
                <app-stk-push purpose="school_booking" audience="client" [bookingId]="b.id" [amount]="b.due" [maxAmount]="b.due" [editableAmount]="false"
                  [phone]="b.phone ?? f.phone" (paid)="afterPay()" (cancelled)="closeBooking()" />
              } @else {
                <div class="p-kicker">{{ picked().length }} course{{ picked().length === 1 ? '' : 's' }}</div>
                <h2 class="p-h1" style="margin-top:4px">Your booking</h2>
                <div class="p-card">
                  @for (c of picked(); track c.id) {
                    <div class="p-list-line"><span>{{ c.name }}</span><span>{{ fee(c) | ksh }}</span></div>
                  }
                  @if (creditToUse() > 0) { <div class="p-list-line"><span>From an earlier booking</span><span>− {{ creditToUse() | ksh }}</span></div> }
                  <div class="p-list-line total"><span>To pay now</span><span data-testid="book-to-pay">{{ toPay() | ksh }}</span></div>
                </div>
                @if (offerCourses().length) {
                  @if (saving() > 0) {
                    <div class="p-save" data-testid="offer-saving">Offer applied. You save <span data-testid="offer-saving-amount">{{ saving() | ksh }}</span> on the course fees. Pay the booking fee by {{ offerUntil() }} to keep it.</div>
                  } @else {
                    <div class="p-note" data-testid="offer-hint">Choose a start date in {{ offerMonth() }} to get the offer ({{ offerCourses().join(' and ') }}).</div>
                  }
                }
                <label class="p-field"><span>Student's full name</span><input class="p-input" [(ngModel)]="f.name" data-testid="book-name" /></label>
                <label class="p-field"><span>Student's phone</span><input class="p-input" type="tel" inputmode="tel" [(ngModel)]="f.phone" data-testid="book-phone" /></label>
                <label class="p-field"><span>Email (optional)</span><input class="p-input" type="email" [(ngModel)]="f.email" /></label>
                <label class="p-field"><span>Parent / guardian / next of kin (optional)</span><input class="p-input" [(ngModel)]="f.guardian_name" data-testid="book-guardian" /></label>
                <label class="p-field"><span>Their phone (optional)</span><input class="p-input" type="tel" inputmode="tel" [(ngModel)]="f.guardian_phone" data-testid="book-guardian-phone" /></label>
                <label class="p-field"><span>When would you like to start?</span><input class="p-input" type="date" [min]="today" [(ngModel)]="f.preferred_start" data-testid="book-start" /></label>
                <label class="p-field"><span>Anything else? (optional)</span><textarea class="p-input" [(ngModel)]="f.notes" placeholder="e.g. experience, questions"></textarea></label>
                <div class="p-card" data-testid="book-terms-box">
                  <button type="button" class="p-link" style="padding:6px 0;font-weight:700" (click)="termsOpen.set(!termsOpen()); termsSeen.set(true)" data-testid="book-terms-toggle">
                    {{ termsOpen() ? 'Hide the terms' : 'Read the terms and conditions (required)' }}</button>
                  @if (termsOpen()) {
                    <div data-testid="book-terms" style="margin-top:6px">
                      <div style="font-weight:700;margin-bottom:6px">{{ termsTitle }}</div>
                      @for (t of terms; track t.head; let i = $index) {
                        <p class="p-small" style="margin:0 0 8px"><b>{{ i + 1 }}. {{ t.head }}.</b> {{ t.text }}</p>
                      }
                    </div>
                  }
                </div>
                <label class="p-check"><input type="checkbox" [(ngModel)]="f.agree" [disabled]="!termsSeen()" data-testid="book-agree" />
                  <span><b>I have read and agree to the terms and conditions</b><small>{{ termsSeen() ? 'This includes that the booking fee is non-refundable. If the booking is not accepted or I cancel, the money counts toward my next booking.' : 'Open "Read the terms" first to be able to tick this.' }}</small></span></label>
                @if (error()) { <div class="p-error">{{ error() }}</div> }
                <button class="p-btn block" (click)="send()" [disabled]="busy()" data-testid="book-send">{{ toPay() > 0 ? 'Book and pay ' + (toPay() | ksh) : 'Book' }}</button>
              }
            </div>
          </ion-content>
        </ng-template>
      </ion-modal>

      <!-- pay fees -->
      <ion-modal [isOpen]="!!paying()" (didDismiss)="paying.set(null)" [initialBreakpoint]="0.92" [breakpoints]="[0, 0.92]">
        <ng-template>
          <ion-content class="ion-padding portal">
            @if (paying(); as e) {
              <h3 class="p-serif" style="margin-top:6px">{{ e.course }} fees</h3>
              <p class="p-muted p-small">Balance {{ e.balance | ksh }}. Pay any amount up to the balance.</p>
              <app-stk-push purpose="school_fee" audience="client" [studentId]="e.id" [amount]="e.balance" [maxAmount]="e.balance"
                [phone]="e.phone ?? p.me()?.phone ?? null" (paid)="paying.set(null); load()" (cancelled)="paying.set(null)" />
            }
          </ion-content>
        </ng-template>
      </ion-modal>
    </ion-content>
    @if (picked().length && !booking()) {
      <div class="p-sticky" data-testid="book-bar">
        <div class="bar">
          <div class="sum"><div class="a">{{ picked().length }} course{{ picked().length === 1 ? '' : 's' }} · {{ feeTotal() | ksh }}</div>
            <div class="b">Booking fee – one month each</div></div>
          <button class="p-btn" (click)="openBooking()" data-testid="book-open">Book</button>
        </div>
      </div>
    }
    <app-school-receipt-sheet [paymentId]="recOpen()" [load]="loadReceipt" (closed)="recOpen.set(null)" />
    <app-portal-tabs />
  `,
})
export class PortalSchoolPage implements ViewWillEnter, ViewDidLeave {
  readonly p = inject(PortalService);
  private ui = inject(Ui);
  private router = inject(Router);
  readonly info = signal<SchoolInfo | null>(null);
  readonly receipts = signal<SchoolReceiptRow[]>([]);
  readonly recOpen = signal<string | null>(null);
  readonly loadReceipt = (id: string) => this.p.schoolReceipt(id);
  readonly paying = signal<SchoolInfo['enrolments'][number] | null>(null);
  readonly pickedIds = signal<string[]>([]);
  readonly booking = signal(false);
  readonly step = signal<Step>('form');
  readonly made = signal<SchoolBooking | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly courses = computed(() => this.p.catalog()?.courses ?? []);
  readonly picked = computed(() => this.courses().filter((c) => this.pickedIds().includes(c.id)));
  readonly feeTotal = computed(() => this.picked().reduce((t, c) => t + bookingFee(c), 0));
  readonly creditToUse = computed(() => Math.min(this.info()?.credit ?? 0, this.feeTotal()));
  readonly toPay = computed(() => this.feeTotal() - this.creditToUse());
  readonly today = ymd(new Date());
  /** the offer for a course (shown as a tag) */
  offerOf(c: PCourse) {
    return this.p.offers().find((o) => o.course_id === c.id) ?? null;
  }
  /** picked courses that have an offer */
  offerCourses() {
    return this.picked().filter((c) => this.offerOf(c)).map((c) => c.name);
  }
  /** the saving on the whole course fees, for the chosen start date */
  saving() {
    const start = this.f.preferred_start;
    return Math.round(this.picked().reduce((t, c) => {
      const o = this.offerOf(c);
      return o && start && start >= o.start_from && start <= o.start_to ? t + (courseTotal(c) * Number(o.pct)) / 100 : t;
    }, 0));
  }
  offerUntil() {
    const o = this.p.offers()[0];
    return o ? new Date(new Date(o.book_until).getTime() - 60_000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'Africa/Nairobi' }) : '';
  }
  offerMonth() {
    const o = this.p.offers()[0];
    return o ? new Date(o.start_from + 'T12:00:00').toLocaleDateString('en-GB', { month: 'long' }) : '';
  }
  readonly terms = SCHOOL_TERMS;
  readonly termsTitle = SCHOOL_TERMS_TITLE;
  readonly termsOpen = signal(false);
  readonly termsSeen = signal(false);
  readonly total = courseTotal;
  readonly fee = bookingFee;
  f = this.blank();
  private timer?: ReturnType<typeof setInterval>;
  marking = signal<string | null>(null);
  daysOpen = signal<string | null>(null);
  days = signal<AttDay[]>([]);

  constructor() {
    addIcons({ addOutline, checkmarkOutline, personOutline, ribbonOutline, timeOutline, walletOutline });
  }
  ionViewWillEnter() {
    void this.load();
    // balances change when the school records a payment: keep them fresh while the page is open
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (this.p.signedIn() && !this.booking() && !this.paying() && document.visibilityState === 'visible') void this.load(true);
    }, 15_000);
  }
  ionViewDidLeave() {
    clearInterval(this.timer);
  }
  async load(quiet = false) {
    try {
      await this.p.loadCatalog();
      void this.p.loadOffers();
      if (this.p.signedIn()) {
        if (!this.p.me()) await this.p.loadMe();
        this.info.set(this.norm(await this.p.school()));
        this.receipts.set(await this.p.schoolReceipts().catch(() => []));
      } else this.info.set(null);
    } catch (e) {
      if (!quiet) this.ui.error(e);
    }
  }
  /** an older server sends no bookings / credit yet */
  private norm(s: SchoolInfo): SchoolInfo {
    return { ...s, credit: Number(s.credit ?? 0), bookings: s.bookings ?? [], applications: s.applications ?? [], enrolments: s.enrolments ?? [] };
  }
  appStatus(s: string) {
    return APP_STATUS[s] ?? { label: s, tone: 'info' };
  }
  bookStatus(s: string) {
    return BOOK_STATUS[s] ?? { label: s, tone: 'info' };
  }
  courseNames(b: SchoolBooking) {
    return b.items.map((i) => i.course).join(', ');
  }
  isPicked(c: PCourse) {
    return this.pickedIds().includes(c.id);
  }
  toggle(c: PCourse) {
    this.pickedIds.update((ids) => (ids.includes(c.id) ? ids.filter((x) => x !== c.id) : [...ids, c.id]));
  }
  private blank() {
    return { name: '', phone: '', email: '', guardian_name: '', guardian_phone: '', preferred_start: '', notes: '', agree: false };
  }
  openBooking() {
    if (!this.p.signedIn()) {
      this.ui.toast('Sign in first – it takes a minute', 'medium');
      void this.router.navigate(['/portal/sign-in'], { queryParams: { returnUrl: '/portal/school' } });
      return;
    }
    const me = this.p.me();
    this.f = { ...this.blank(), name: me?.name ?? '', phone: me?.phone ?? '', email: me?.email ?? '' };
    this.error.set('');
    this.termsOpen.set(false);
    this.termsSeen.set(false);
    this.made.set(null);
    this.step.set('form');
    this.booking.set(true);
  }
  payBooking(b: SchoolBooking) {
    this.made.set(b);
    this.step.set('pay');
    this.booking.set(true);
  }
  closeBooking() {
    if (!this.booking()) return;
    const finished = this.step() !== 'form';
    this.booking.set(false);
    if (finished) {
      if (this.step() === 'done') this.pickedIds.set([]);
      void this.load();
    }
    this.step.set('form');
  }
  async send() {
    this.error.set('');
    if (this.f.name.trim().length < 3) return this.error.set("Enter the student's full name");
    if (!this.f.phone.trim()) return this.error.set("Enter the student's phone number");
    if (!this.termsSeen()) return this.error.set('Please read the terms and conditions first');
    if (!this.f.agree) return this.error.set('Tick that you agree to the terms and conditions');
    this.busy.set(true);
    try {
      const b = await this.p.bookSchool({ course_ids: this.pickedIds(), ...this.f, terms_version: SCHOOL_TERMS_VERSION });
      this.made.set(b);
      this.pickedIds.set([]);
      this.step.set(b.due > 0 ? 'pay' : 'done');
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.busy.set(false);
    }
  }
  async afterPay() {
    try {
      const s = this.norm(await this.p.school());
      this.info.set(s);
      const b = s.bookings.find((x) => x.id === this.made()?.id);
      if (b) this.made.set(b);
    } catch {
      /* the booking list refreshes on close */
    }
    this.step.set('done');
  }
  async cancelBooking(b: SchoolBooking) {
    const kept = b.paid + b.credit_used > 0;
    const msg = kept
      ? `Cancel ${b.booking_no}? The booking fee is non-refundable, but ${this.ksh(b.paid + b.credit_used)} will count when you book again within 3 months.`
      : `Cancel ${b.booking_no}?`;
    if (!(await this.ui.confirm('Cancel booking', msg, 'Cancel booking'))) return;
    try {
      await this.p.cancelSchoolBooking(b.id);
      this.ui.toast('Booking cancelled', 'medium');
      await this.load();
    } catch (e) {
      this.ui.error(e);
    }
  }
  /** "I'm present today": the teacher and the owner are told */
  async present(e: SchoolInfo['enrolments'][number]) {
    this.marking.set(e.id);
    try {
      await this.p.markPresent(e.id);
      this.ui.toast('Marked present – your teacher has been told', 'success');
      await this.load(true);
      if (this.daysOpen() === e.id) await this.loadDays(e.id);
    } catch (err) {
      this.ui.error(err);
      await this.load(true);
    } finally {
      this.marking.set(null);
    }
  }
  async toggleDays(id: string) {
    if (this.daysOpen() === id) { this.daysOpen.set(null); return; }
    this.days.set([]);
    this.daysOpen.set(id);
    await this.loadDays(id);
  }
  private async loadDays(id: string) {
    try { this.days.set((await this.p.schoolAttendance(id)).days ?? []); } catch (err) { this.ui.error(err); }
  }
  private ksh(n: number) {
    return 'KSh ' + Math.round(n).toLocaleString('en-KE');
  }
  async withdraw(id: string) {
    if (!(await this.ui.confirm('Withdraw application', 'Withdraw this application?', 'Withdraw'))) return;
    try {
      await this.p.withdraw(id);
      this.ui.toast('Application withdrawn', 'medium');
      await this.load();
    } catch (e) {
      this.ui.error(e);
    }
  }
}

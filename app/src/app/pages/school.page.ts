import { DatePipe } from '@angular/common';
import { Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonInput, IonItem, IonLabel, IonMenuButton, IonModal,
  IonSearchbar, IonSegment, IonSegmentButton, IonSelect, IonSelectOption, IonTextarea, IonTitle, IonToggle, IonToolbar,
  ViewWillEnter,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import { addOutline } from 'ionicons/icons';
import { DataService } from '../core/data.service';
import { Attendance, AttDay, Course, PaymentInput, SchoolBooking, SchoolBookingItem, Student, methodLabel } from '../core/models';
import { AttendanceListComponent, CourseProgressComponent } from '../core/course-progress.component';
import { SchoolAttendanceComponent } from './school-attendance.component';
import { NotConfiguredComponent } from '../core/not-configured.component';
import { PayDialogComponent } from '../core/pay-dialog.component';
import { KshPipe, Ui, ymd } from '../core/ui';
import { StaffAuthService } from '../core/staff-auth.service';
import { SchoolReceiptRow } from '../core/receipt';
import { SchoolReceiptSheetComponent } from '../core/school-receipt-sheet.component';
import { SCHOOL_TERMS, SCHOOL_TERMS_TITLE, SCHOOL_TERMS_VERSION } from '../core/school-terms';

type Tab = 'students' | 'attendance' | 'courses' | 'bookings' | 'applications';
interface AcceptItem extends SchoolBookingItem { off: number | null; mode: 'ksh' | 'pct'; teacher_id: string | null; }
interface Accepting { b: SchoolBooking; start: string; note: string; items: AcceptItem[]; }

@Component({
  selector: 'app-school',
  imports: [
    FormsModule, DatePipe, KshPipe, IonHeader, IonToolbar, IonButtons, IonMenuButton, IonTitle, IonContent, IonButton, IonIcon,
    IonSegment, IonSegmentButton, IonLabel, IonSearchbar, IonModal, IonItem, IonInput, IonSelect, IonSelectOption, IonTextarea,
    IonToggle, NotConfiguredComponent, PayDialogComponent, CourseProgressComponent, AttendanceListComponent, SchoolAttendanceComponent, SchoolReceiptSheetComponent,
  ],
  template: `
    <ion-header><ion-toolbar>
      <ion-buttons slot="start"><ion-menu-button></ion-menu-button></ion-buttons>
      <ion-title>Hair and Beauty School</ion-title>
      <ion-buttons slot="end">
        @if (tab() === 'students' || tab() === 'courses') {
          <ion-button (click)="tab() === 'students' ? editStudent(null) : editCourse(null)"><ion-icon slot="start" name="add-outline"></ion-icon>{{ tab() === 'students' ? 'Enrol' : 'Course' }}</ion-button>
        }
      </ion-buttons>
    </ion-toolbar></ion-header>
    <ion-content>
      <div class="page-wrap">
        <app-not-configured />
        <div class="school-brand"><img src="assets/school-logo.png" alt="Dantesras Hair and Beauty School logo" /></div>
        <ion-segment [value]="tab()" (ionChange)="tab.set($any($event.detail.value))" [scrollable]="true">
          <ion-segment-button value="students"><ion-label>Students</ion-label></ion-segment-button>
          <ion-segment-button value="attendance" data-testid="tab-attendance"><ion-label>Attendance</ion-label></ion-segment-button>
          @if (data.owner()) {
            <ion-segment-button value="bookings" data-testid="tab-bookings"><ion-label>Bookings ({{ openBookings().length }})</ion-label></ion-segment-button>
          }
          <ion-segment-button value="courses"><ion-label>Courses</ion-label></ion-segment-button>
          @if (applications().length) {
            <ion-segment-button value="applications"><ion-label>Applications ({{ applications().length }})</ion-label></ion-segment-button>
          }
        </ion-segment>

        @if (tab() === 'bookings' && data.owner()) {
          <p class="muted small" style="margin-top:12px">Booked in the client app. One month's fee per course holds the place – non-refundable, but it counts if they book again within 3 months. Only you see bookings and give discounts.</p>
          @for (b of openBookings(); track b.id) {
            <div class="card request" style="margin-bottom:10px" data-testid="sb-card" [attr.data-no]="b.booking_no">
              <div class="row"><strong>{{ b.booking_no }} · {{ b.name }}</strong><span class="muted">{{ b.phone }}</span><span class="spacer"></span>
                <span class="pill {{ b.status === 'held' ? 'confirmed' : 'requested' }}" data-testid="sb-status">{{ b.status === 'held' ? 'Fee paid – place held' : 'Waiting for booking fee' }}</span></div>
              <div class="small" style="margin-top:6px">Courses: <strong>{{ names(b) }}</strong></div>
              @if (offerLabel(b); as ol) { <div class="small" data-testid="sb-offer"><span class="pill confirmed">{{ ol }}</span></div> }
              <div class="small">Booking fee: <strong data-testid="sb-paid">{{ b.paid + b.credit_used | ksh }} of {{ b.fee_total | ksh }}</strong>
                @if (b.credit_used > 0) { <span class="muted"> ({{ b.credit_used | ksh }} from an earlier booking)</span> }</div>
              <div class="small">Wants to start: <strong>{{ b.preferred_start ? (b.preferred_start | date: 'd MMM y') : 'not given' }}</strong> · booked {{ b.created_at | date: 'd MMM HH:mm' }}</div>
              @if (b.guardian_name || b.guardian_phone) { <div class="small muted">Guardian / next of kin: {{ b.guardian_name }} {{ b.guardian_phone }}</div> }
              @if (b.email) { <div class="small muted">{{ b.email }}</div> }
              <div class="small" data-testid="sb-terms" [style.color]="b.terms_accepted_at ? 'var(--ion-color-success-shade, #1a7a4a)' : 'var(--ion-color-danger)'">{{ b.terms_accepted_at ? 'Agreed to the terms (' + b.terms_version + ') on ' + (b.terms_accepted_at | date: 'd MMM y HH:mm') : 'No record of agreeing to the terms (booked before they were added)' }}</div>
              @if (b.notes) { <div class="small muted">Note: {{ b.notes }}</div> }
              <div class="row" style="margin-top:8px">
                <ion-button size="small" fill="outline" (click)="showReceipts(null, b.id, b.booking_no)" data-testid="sb-receipts">Receipts</ion-button>
                <ion-button size="small" (click)="openAccept(b)" data-testid="sb-accept">Accept</ion-button>
                <ion-button size="small" fill="clear" color="danger" (click)="declineBooking(b)" data-testid="sb-decline">Decline</ion-button>
              </div>
            </div>
          } @empty { <div class="empty">No school bookings waiting.</div> }
          @if (pastBookings().length) {
            <div class="section-title">Answered lately</div>
            <div class="card">
              <table class="t"><tbody>
                @for (b of pastBookings(); track b.id) {
                  <tr data-testid="sb-past">
                    <td><strong>{{ b.booking_no }}</strong><br /><span class="muted small">{{ b.answered_at | date: 'd MMM' }}</span></td>
                    <td>{{ b.name }}<br /><span class="muted small">{{ names(b) }}</span></td>
                    <td><span class="pill">{{ pastLabel(b.status) }}</span></td>
                  </tr>
                }
              </tbody></table>
            </div>
          }
        }

        @if (tab() === 'applications') {
          <p class="muted small" style="margin-top:12px">Older applications sent from the client app. Accepting creates the student with the full course fee as balance.</p>
          @for (a of applications(); track a.id) {
            <div class="card request" style="margin-bottom:10px" data-testid="application">
              <div class="row"><strong>{{ a.name }}</strong><span class="muted">{{ a.phone }}</span><span class="spacer"></span><span class="pill requested">{{ a.courses?.name }}</span></div>
              <div class="small" style="margin-top:4px">Wants to start: <strong>{{ a.preferred_start ? (a.preferred_start | date: 'd MMM y') : 'not given' }}</strong> · sent {{ a.created_at | date: 'd MMM HH:mm' }}</div>
              @if (a.guardian_name || a.guardian_phone) { <div class="small muted">Guardian / next of kin: {{ a.guardian_name }} {{ a.guardian_phone }}</div> }
              @if (a.email) { <div class="small muted">{{ a.email }}</div> }
              @if (a.notes) { <div class="small muted">Note: {{ a.notes }}</div> }
              <div class="row" style="margin-top:8px">
                <ion-button size="small" (click)="acceptApp(a)">Accept</ion-button>
                <ion-button size="small" fill="clear" color="danger" (click)="declineApp(a)">Decline</ion-button>
              </div>
            </div>
          } @empty { <div class="empty">No new applications.</div> }
        }

        @if (tab() === 'students') {
          <div class="grid" style="margin-top:12px">
            <div class="card stat"><div class="label">Active students</div><div class="value">{{ active().length }}</div></div>
            <div class="card stat"><div class="label">Fees collected (all)</div><div class="value">{{ collected() | ksh }}</div></div>
            <div class="card stat"><div class="label">Balances owed</div><div class="value maroon">{{ owed() | ksh }}</div></div>
          </div>
          <ion-searchbar placeholder="Search students" [(ngModel)]="term"></ion-searchbar>
          <div class="card">
            <table class="t">
              <thead><tr><th>Student</th><th>Course</th><th class="num">Paid</th><th class="num">Balance</th></tr></thead>
              <tbody>
                @for (s of filtered(); track s.id) {
                  <tr (click)="openStudent(s)" style="cursor:pointer" [style.opacity]="s.status === 'active' ? 1 : 0.5" data-testid="student-row">
                    <td><strong>{{ s.name }}</strong><br /><span class="muted small">{{ s.phone }}</span>
                      <app-course-progress [start]="s.start_date" [finish]="s.finish_date" [phase]="s.phase" [status]="s.status" [att]="s.attendance" /></td>
                    <td>{{ s.course_name }}@if (s.teacher_name) { <br /><span class="muted small">Teacher: {{ s.teacher_name }}</span> }@if (s.status !== 'active') { <br /><span class="pill">{{ s.status }}</span> }</td>
                    <td class="num">{{ s.paid | ksh }}</td>
                    <td class="num"><strong [class.maroon]="(s.balance ?? 0) > 0">{{ s.balance | ksh }}</strong></td>
                  </tr>
                } @empty { <tr><td colspan="4" class="empty">No students yet.</td></tr> }
              </tbody>
            </table>
          </div>
        }

        @if (tab() === 'attendance') {
          <app-school-attendance [students]="students()" [teachers]="teachers()" (openStudent)="openById($event)" (changed)="load()" />
        }

        @if (tab() === 'courses') {
          <div class="card" style="margin-top:12px">
            <table class="t">
              <thead><tr><th>Course</th><th>Duration</th><th class="num">Fee</th><th class="num">Full course</th><th class="num">Booking fee</th></tr></thead>
              <tbody>
                @for (c of data.courses(); track c.id) {
                  <tr (click)="editCourse(c)" style="cursor:pointer" [style.opacity]="c.active ? 1 : 0.45" data-testid="course-row">
                    <td><strong>{{ c.name }}</strong></td>
                    <td>{{ c.duration_value }} {{ c.duration_unit }}</td>
                    <td class="num">{{ c.fee | ksh }}{{ c.fee_type === 'monthly' ? ' / month' : '' }}</td>
                    <td class="num">{{ courseTotal(c) | ksh }}</td>
                    <td class="num">{{ bookingFee(c) | ksh }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          <p class="muted small">Classes run Monday – Friday from 9:00 am. The booking fee is one month's fee (a whole-course fee split by months, 4 weeks = 1 month) unless you type another amount on the course.</p>
        }
      </div>

      <!-- accept a booking: discount + teacher per course (owner) -->
      <ion-modal [isOpen]="!!accepting()" (didDismiss)="accepting.set(null)" class="wide">
        <ng-template>
          <ion-header><ion-toolbar><ion-title>Accept {{ accepting()?.b?.booking_no }}</ion-title>
            <ion-buttons slot="end"><ion-button (click)="accepting.set(null)">Close</ion-button></ion-buttons></ion-toolbar></ion-header>
          <ion-content class="ion-padding">
            @if (accepting(); as a) {
              <p><strong>{{ a.b.name }}</strong> · booking fee held <strong>{{ a.b.paid + a.b.credit_used | ksh }}</strong>
                @if (a.b.status !== 'held') { <span class="maroon"> – not fully paid yet</span> }</p>
              <ion-item lines="none" class="field"><ion-input label="Start date" labelPlacement="stacked" type="date" [(ngModel)]="a.start" data-testid="sb-start"></ion-input></ion-item>
              @for (it of a.items; track it.id; let n = $index) {
                <div class="card" style="margin:10px 0" data-testid="sb-item" [attr.data-course]="it.course">
                  <div class="row"><strong>{{ it.course }}</strong><span class="spacer"></span><span class="muted small">Course fee {{ it.course_total | ksh }}</span></div>
                  <div class="form-grid">
                    <ion-item lines="none" class="field"><ion-input label="Discount" labelPlacement="stacked" type="number" min="0" inputmode="numeric"
                      placeholder="0" [(ngModel)]="it.off" data-testid="sb-discount"></ion-input></ion-item>
                    <ion-item lines="none" class="field">
                      <ion-select label="Discount in" labelPlacement="stacked" interface="popover" [(ngModel)]="it.mode" data-testid="sb-mode">
                        <ion-select-option value="ksh">KSh</ion-select-option>
                        <ion-select-option value="pct">% of the course fee</ion-select-option>
                      </ion-select>
                    </ion-item>
                    <ion-item lines="none" class="field">
                      <ion-select label="Teacher" labelPlacement="stacked" interface="popover" placeholder="Choose later" [(ngModel)]="it.teacher_id" data-testid="sb-teacher">
                        <ion-select-option [value]="null">Choose later</ion-select-option>
                        @for (t of teachers(); track t.id) { <ion-select-option [value]="t.id">{{ t.name }}</ion-select-option> }
                      </ion-select>
                    </ion-item>
                  </div>
                  <table class="t small"><tbody>
                    <tr><td>Discount</td><td class="num" data-testid="sb-discount-amount">− {{ disc(it) | ksh }}</td></tr>
                    <tr><td>New course fee</td><td class="num"><strong data-testid="sb-new-total">{{ it.course_total - disc(it) | ksh }}</strong></td></tr>
                    <tr><td>Booking fee counted</td><td class="num">− {{ preview(a)[n] | ksh }}</td></tr>
                    <tr><td><strong>Balance to pay</strong></td><td class="num"><strong class="maroon" data-testid="sb-balance">{{ it.course_total - disc(it) - preview(a)[n] | ksh }}</strong></td></tr>
                  </tbody></table>
                </div>
              }
              <ion-item lines="none" class="field"><ion-textarea label="Message to the student (optional)" labelPlacement="stacked" autoGrow="true" [(ngModel)]="a.note"></ion-textarea></ion-item>
              <div class="row" style="margin-top:12px">
                <span class="spacer"></span>
                <ion-button fill="clear" color="medium" (click)="accepting.set(null)">Cancel</ion-button>
                <ion-button (click)="saveAccept(a)" [disabled]="busy()" data-testid="sb-accept-save">Accept and enrol</ion-button>
              </div>
            }
          </ion-content>
        </ng-template>
      </ion-modal>

      <!-- enrol / edit student -->
      <ion-modal [isOpen]="!!studentForm()" (didDismiss)="studentForm.set(null)" class="wide">
        <ng-template>
          <ion-header><ion-toolbar><ion-title>{{ studentForm()?.id ? 'Edit student' : 'Enrol student' }}</ion-title></ion-toolbar></ion-header>
          <ion-content class="ion-padding">
            @if (studentForm(); as f) {
              <div class="form-grid">
                <ion-item lines="none" class="field"><ion-input label="Full name" labelPlacement="stacked" [(ngModel)]="f.name"></ion-input></ion-item>
                <ion-item lines="none" class="field"><ion-input label="Phone" labelPlacement="stacked" type="tel" [(ngModel)]="f.phone"></ion-input></ion-item>
                <ion-item lines="none" class="field"><ion-input label="Guardian / next of kin" labelPlacement="stacked" [(ngModel)]="f.guardian_name"></ion-input></ion-item>
                <ion-item lines="none" class="field"><ion-input label="Guardian phone" labelPlacement="stacked" type="tel" [(ngModel)]="f.guardian_phone"></ion-input></ion-item>
                <ion-item lines="none" class="field">
                  <ion-select label="Course" labelPlacement="stacked" interface="popover" [(ngModel)]="f.course_id" (ionChange)="courseChanged(f)">
                    @for (c of data.courses(); track c.id) { <ion-select-option [value]="c.id">{{ c.name }}</ion-select-option> }
                  </ion-select>
                </ion-item>
                <ion-item lines="none" class="field">
                  <ion-select label="Teacher" labelPlacement="stacked" interface="popover" placeholder="Not chosen" [(ngModel)]="f.teacher_id" data-testid="student-teacher">
                    <ion-select-option [value]="null">Not chosen</ion-select-option>
                    @for (t of teachers(); track t.id) { <ion-select-option [value]="t.id">{{ t.name }}</ion-select-option> }
                  </ion-select>
                </ion-item>
                <ion-item lines="none" class="field"><ion-input label="Start date" labelPlacement="stacked" type="date" [(ngModel)]="f.start_date"></ion-input></ion-item>
                <ion-item lines="none" class="field"><ion-input label="Total course fee (KSh)" labelPlacement="stacked" type="number" [(ngModel)]="f.total_fee"></ion-input></ion-item>
                <ion-item lines="none" class="field">
                  <ion-select label="Status" labelPlacement="stacked" interface="popover" [(ngModel)]="f.status">
                    <ion-select-option value="active">Active</ion-select-option>
                    <ion-select-option value="completed">Completed</ion-select-option>
                    <ion-select-option value="dropped">Dropped out</ion-select-option>
                  </ion-select>
                </ion-item>
                @if (f.status === 'dropped') {
                  <ion-item lines="none" class="field"><ion-input label="Date they left" labelPlacement="stacked" type="date" [(ngModel)]="f.ended_at" data-testid="student-ended"></ion-input></ion-item>
                }
              </div>
              @if (f.status === 'dropped') {
                <ion-item lines="none" class="field"><ion-input label="Why they dropped out (needed)" labelPlacement="stacked" [(ngModel)]="f.end_reason" data-testid="student-end-reason"></ion-input></ion-item>
              }
              <ion-item lines="none" class="field"><ion-textarea label="Notes" labelPlacement="stacked" autoGrow="true" [(ngModel)]="f.notes"></ion-textarea></ion-item>
              @if (!f.id) {
                <div class="card" style="margin-top:10px" data-testid="desk-terms-box">
                  <ion-button size="small" fill="outline" (click)="deskTermsOpen.set(!deskTermsOpen()); deskTermsSeen.set(true)" data-testid="desk-terms-toggle">{{ deskTermsOpen() ? 'Hide the terms' : 'Read the terms and conditions to the student (required)' }}</ion-button>
                  @if (deskTermsOpen()) {
                    <div data-testid="desk-terms" style="margin-top:8px">
                      <strong>{{ termsTitle }}</strong>
                      @for (t of terms; track t.head; let i = $index) { <p class="small" style="margin:6px 0"><b>{{ i + 1 }}. {{ t.head }}.</b> {{ t.text }}</p> }
                    </div>
                  }
                  <label class="row" style="margin-top:8px;gap:8px;align-items:flex-start"><input type="checkbox" [(ngModel)]="deskAgree" [disabled]="!deskTermsSeen()" data-testid="desk-agree" />
                    <span><b>The student (or parent / guardian if under 18) has read and agreed to the terms and conditions</b></span></label>
                </div>
              }
              <div class="row" style="margin-top:12px">
                <span class="spacer"></span>
                <ion-button fill="clear" color="medium" (click)="studentForm.set(null)">Cancel</ion-button>
                <ion-button (click)="saveStudent(f)" data-testid="student-save">Save</ion-button>
              </div>
            }
          </ion-content>
        </ng-template>
      </ion-modal>

      <!-- student detail: fees -->
      <ion-modal [isOpen]="!!selected()" (didDismiss)="selected.set(null)" class="wide">
        <ng-template>
          <ion-header><ion-toolbar><ion-title>{{ selected()?.name }}</ion-title>
            <ion-buttons slot="end"><ion-button (click)="editStudent(selected())">Edit</ion-button><ion-button (click)="selected.set(null)">Close</ion-button></ion-buttons></ion-toolbar></ion-header>
          <ion-content class="ion-padding">
            @if (selected(); as s) {
              <p>{{ s.course_name }} · {{ s.phone }}</p>
              <app-course-progress [start]="s.start_date" [finish]="s.finish_date" [phase]="s.phase" [status]="s.status" [att]="att()?.summary ?? s.attendance" [showToday]="true" />
              @if (s.terms_accepted_at) { <p class="small muted" data-testid="student-terms-line">Agreed to the terms ({{ s.terms_version }}) on {{ s.terms_accepted_at | date: 'd MMM y' }}{{ s.terms_accepted_by ? ' · recorded by ' + s.terms_accepted_by : '' }}</p> }
              <p class="small" data-testid="student-teacher-line">Teacher: <strong>{{ s.teacher_name || 'not chosen yet' }}</strong></p>
              <div class="grid">
                <div class="card stat"><div class="label">Course fee</div><div class="value">{{ s.total_fee | ksh }}</div>
                  @if ((s.discount ?? 0) > 0) { <div class="muted small">after {{ s.discount | ksh }} discount</div> }</div>
                <div class="card stat"><div class="label">Paid</div><div class="value">{{ s.paid | ksh }}</div></div>
                <div class="card stat"><div class="label">Balance</div><div class="value maroon">{{ s.balance | ksh }}</div></div>
              </div>
              @if ((s.balance ?? 0) > 0) {
                <div class="section-title">Receive fee payment</div>
                <app-pay-dialog [due]="s.balance ?? null" [pay]="payFee" [stk]="{ purpose: 'school_fee', student_id: s.id, phone: s.phone }" (done)="afterFee()" (cancelled)="selected.set(null)" />
              }
              <div class="section-title">Payment history</div>
              <table class="t"><tbody>
                @for (p of feePayments(); track p.id) {
                  <tr><td>{{ p.paid_at | date: 'd MMM y, HH:mm' }}</td><td>{{ mLabel(p.method) }}{{ p.mpesa_ref ? ' (…' + p.mpesa_ref + ')' : '' }}</td><td class="num">{{ p.amount | ksh }}</td></tr>
                }
                @if ((s.booking_credit ?? 0) > 0) {
                  <tr><td>Booking fee</td><td>Paid in the app when booking</td><td class="num">{{ s.booking_credit | ksh }}</td></tr>
                }
                @if (!feePayments().length && !(s.booking_credit ?? 0)) { <tr><td class="muted">No payments yet.</td></tr> }
              </tbody></table>
              <ion-button fill="outline" size="small" (click)="showReceipts(s.id, null, s.name)" data-testid="student-receipts">Receipts</ion-button>
              @if (s.phase !== 'upcoming') {
                <div class="section-title">Attendance</div>
                <p class="muted small" style="margin:0 0 6px">Tap Change to correct a day (a reason is needed).</p>
                <app-attendance-list [days]="att()?.days ?? []" [canEdit]="true" (fix)="fixDay(s, $event)" />
              }
            }
          </ion-content>
        </ng-template>
      </ion-modal>

      <!-- receipts of a student or a booking -->
      <ion-modal [isOpen]="!!recList()" (didDismiss)="recList.set(null)">
        <ng-template>
          <ion-header><ion-toolbar><ion-title>Receipts · {{ recList()?.title }}</ion-title>
            <ion-buttons slot="end"><ion-button (click)="recList.set(null)" data-testid="rec-list-close">Close</ion-button></ion-buttons></ion-toolbar></ion-header>
          <ion-content class="ion-padding">
            @for (x of recList()?.rows ?? []; track x.id) {
              <div class="card row" data-testid="rec-row" [attr.data-no]="x.receipt_no">
                <div><strong>{{ x.receipt_no }}</strong> · {{ x.label }}<div class="small muted">{{ x.paid_at | date: 'd MMM y, HH:mm' }} · {{ mLabel(x.method) }}{{ x.mpesa_ref ? ' (…' + x.mpesa_ref + ')' : '' }}</div></div>
                <span class="spacer"></span><strong>{{ x.amount | ksh }}</strong>
                <ion-button size="small" (click)="recOpen.set(x.id)" data-testid="rec-open">Open</ion-button>
              </div>
            } @empty { <div class="empty">No payments yet, so no receipts.</div> }
          </ion-content>
        </ng-template>
      </ion-modal>
      <app-school-receipt-sheet [paymentId]="recOpen()" [load]="loadReceipt" (closed)="recOpen.set(null)" />

      <!-- course -->
      <ion-modal [isOpen]="!!courseForm()" (didDismiss)="courseForm.set(null)" class="wide">
        <ng-template>
          <ion-header><ion-toolbar><ion-title>{{ courseForm()?.id ? 'Edit course' : 'New course' }}</ion-title></ion-toolbar></ion-header>
          <ion-content class="ion-padding">
            @if (courseForm(); as c) {
              <div class="form-grid">
                <ion-item lines="none" class="field"><ion-input label="Course name" labelPlacement="stacked" [(ngModel)]="c.name"></ion-input></ion-item>
                <ion-item lines="none" class="field"><ion-input label="Fee (KSh)" labelPlacement="stacked" type="number" [(ngModel)]="c.fee"></ion-input></ion-item>
                <ion-item lines="none" class="field">
                  <ion-select label="Fee is" labelPlacement="stacked" interface="popover" [(ngModel)]="c.fee_type">
                    <ion-select-option value="total">For the whole course</ion-select-option>
                    <ion-select-option value="monthly">Per month</ion-select-option>
                  </ion-select>
                </ion-item>
                <ion-item lines="none" class="field"><ion-input label="Duration" labelPlacement="stacked" type="number" [(ngModel)]="c.duration_value"></ion-input></ion-item>
                <ion-item lines="none" class="field">
                  <ion-select label="Unit" labelPlacement="stacked" interface="popover" [(ngModel)]="c.duration_unit">
                    <ion-select-option value="weeks">Weeks</ion-select-option>
                    <ion-select-option value="months">Months</ion-select-option>
                  </ion-select>
                </ion-item>
                <ion-item lines="none" class="field"><ion-input label="Booking fee (KSh)" labelPlacement="stacked" type="number"
                  [placeholder]="'Auto: ' + autoBookingFee(c)" [(ngModel)]="c.booking_fee" data-testid="course-booking-fee"></ion-input></ion-item>
                <ion-item lines="none" class="field"><ion-toggle [(ngModel)]="c.active">Open for enrolment</ion-toggle></ion-item>
              </div>
              <p class="muted small">Leave the booking fee empty to use one month's fee ({{ autoBookingFee(c) | ksh }}).</p>
              <div class="row" style="margin-top:12px">
                <span class="spacer"></span>
                <ion-button fill="clear" color="medium" (click)="courseForm.set(null)">Cancel</ion-button>
                <ion-button (click)="saveCourse(c)">Save</ion-button>
              </div>
            }
          </ion-content>
        </ng-template>
      </ion-modal>
    </ion-content>
  `,
  styles: `
    .school-brand { background:#000; border-radius: 12px; text-align:center; margin-bottom: 12px; }
    .school-brand img { max-height: 120px; }
  `,
})
export class SchoolPage implements ViewWillEnter {
  readonly data = inject(DataService);
  private ui = inject(Ui);
  readonly tab = signal<Tab>('students');
  /** ?tab=bookings (link from the dashboard) */
  readonly tabParam = input<string>(undefined, { alias: 'tab' });
  readonly applications = signal<Awaited<ReturnType<DataService['courseApplications']>>>([]);
  readonly openBookings = signal<SchoolBooking[]>([]);
  readonly pastBookings = signal<SchoolBooking[]>([]);
  readonly teachers = signal<{ id: string; name: string }[]>([]);
  readonly accepting = signal<Accepting | null>(null);
  readonly busy = signal(false);
  readonly students = signal<Student[]>([]);
  readonly studentForm = signal<Partial<Student> | null>(null);
  private auth = inject(StaffAuthService);
  readonly terms = SCHOOL_TERMS;
  readonly termsTitle = SCHOOL_TERMS_TITLE;
  readonly deskTermsOpen = signal(false);
  readonly deskTermsSeen = signal(false);
  deskAgree = false;
  readonly att = signal<Attendance | null>(null);
  readonly courseForm = signal<Partial<Course> | null>(null);
  readonly selected = signal<Student | null>(null);
  readonly recList = signal<{ title: string; rows: SchoolReceiptRow[] } | null>(null);
  readonly recOpen = signal<string | null>(null);
  readonly loadReceipt = (id: string) => this.data.schoolReceipt(id);
  async showReceipts(student: string | null, booking: string | null, title: string) {
    try {
      this.recList.set({ title, rows: await this.data.schoolReceiptList(student, booking) });
    } catch (e) {
      this.ui.error(e);
    }
  }
  readonly feePayments = signal<Awaited<ReturnType<DataService['studentPayments']>>>([]);
  readonly active = computed(() => this.students().filter((s) => s.status === 'active'));
  readonly collected = computed(() => this.students().reduce((a, s) => a + Number(s.paid ?? 0), 0));
  readonly owed = computed(() => this.active().reduce((a, s) => a + Math.max(0, Number(s.balance ?? 0)), 0));
  readonly mLabel = methodLabel;
  term = '';

  payFee = (p: PaymentInput) => this.data.payStudentFee(this.selected()!.id, p);

  constructor() {
    addIcons({ addOutline });
  }
  ionViewWillEnter() {
    const t = this.tabParam();
    if (t === 'applications' || t === 'courses' || t === 'students' || t === 'bookings' || t === 'attendance') this.tab.set(t);
    this.load();
  }
  async load() {
    if (!this.data.configured) return;
    try {
      const owner = this.data.owner();
      const [st, apps, open, past, teachers] = await Promise.all([
        this.data.students(), this.data.courseApplications(),
        // (bookings / teachers need migration 029; the students list must still show without it)
        owner ? this.data.schoolBookings(true).catch(() => []) : Promise.resolve([]),
        owner ? this.data.schoolBookings(false).catch(() => []) : Promise.resolve([]),
        this.data.schoolTeachers().catch(() => []),
      ]);
      this.students.set(st);
      this.applications.set(apps);
      this.openBookings.set(open);
      this.pastBookings.set(past);
      this.teachers.set(teachers);
      if (this.tab() === 'applications' && !apps.length) this.tab.set(owner ? 'bookings' : 'students');
    } catch (e) {
      this.ui.error(e);
    }
  }

  // ---------- bookings (owner) ----------
  names(b: SchoolBooking) {
    return b.items.map((i) => i.course + (i.teacher ? ` (${i.teacher})` : '')).join(', ');
  }
  pastLabel(s: string) {
    return s === 'accepted' ? 'Accepted' : s === 'declined' ? 'Declined – fee kept' : 'Cancelled by client';
  }
  /** e.g. "Offer: January intake 12.5% off Hairdressing" */
  offerLabel(b: SchoolBooking) {
    const o = b.items.filter((i) => i.offer_pct);
    return o.length ? `Offer: ${o[0].offer_name} · ${o.map((i) => `${Number(i.offer_pct)}% off ${i.course}`).join(', ')}` : '';
  }
  openAccept(b: SchoolBooking) {
    this.accepting.set({
      b, note: '', start: b.preferred_start ?? ymd(new Date()),
      items: b.items.map((i) => ({ ...i, off: i.offer_pct ?? null, mode: i.offer_pct ? 'pct' : 'ksh', teacher_id: null })),
    });
  }
  disc(it: AcceptItem) {
    const v = Math.max(0, Number(it.off) || 0);
    const amt = it.mode === 'pct' ? Math.round((it.course_total * Math.min(v, 100)) / 100) : Math.round(v);
    return Math.min(amt, it.course_total);
  }
  /** how the held booking money lands on each course (same order and rule as the server) */
  preview(a: Accepting) {
    let money = Number(a.b.paid) + Number(a.b.credit_used);
    const first = a.items.map((it) => {
      const apply = Math.max(0, Math.min(money, it.booking_fee, it.course_total - this.disc(it)));
      money -= apply;
      return apply;
    });
    return first.map((apply, n) => {
      const room = a.items[n].course_total - this.disc(a.items[n]) - apply;
      const extra = Math.max(0, Math.min(money, room));
      money -= extra;
      return apply + extra;
    });
  }
  async saveAccept(a: Accepting) {
    if (a.items.some((it) => (Number(it.off) || 0) < 0)) return this.ui.toast('A discount cannot be below 0', 'danger');
    if (a.items.some((it) => it.mode === 'pct' && (Number(it.off) || 0) > 100)) return this.ui.toast('A discount cannot be more than 100%', 'danger');
    this.busy.set(true);
    try {
      await this.data.acceptSchoolBooking(a.b.id, {
        start_date: a.start || null, note: a.note.trim() || null,
        items: a.items.map((it) => ({ id: it.id, discount: this.disc(it), teacher_id: it.teacher_id })),
      });
      this.accepting.set(null);
      this.ui.toast(`${a.b.name} enrolled`);
      await this.load();
    } catch (e) {
      this.ui.error(e);
    } finally {
      this.busy.set(false);
    }
  }
  async declineBooking(b: SchoolBooking) {
    const reason = await this.ui.prompt('Decline booking', 'Reason (the client sees it). The booking fee is kept and counts if they book again within 3 months.');
    if (!reason) return;
    try {
      await this.data.declineSchoolBooking(b.id, reason);
      this.ui.toast('Booking declined');
      await this.load();
    } catch (e) {
      this.ui.error(e);
    }
  }

  // ---------- older applications ----------
  async acceptApp(a: { id: string; name: string; preferred_start: string | null }) {
    const ok = await this.ui.confirm('Accept application', `Enrol ${a.name}? Start date: ${a.preferred_start ?? 'today'}.`, 'Accept');
    if (!ok) return;
    try {
      await this.data.acceptApplication(a.id);
      this.ui.toast('Student enrolled');
      await this.load();
    } catch (e) {
      this.ui.error(e);
    }
  }
  async declineApp(a: { id: string }) {
    const reason = await this.ui.prompt('Decline application', 'Reason (the applicant sees it)');
    if (!reason) return;
    try {
      await this.data.declineApplication(a.id, reason);
      this.ui.toast('Application declined');
      await this.load();
    } catch (e) {
      this.ui.error(e);
    }
  }

  // ---------- students and courses ----------
  filtered() {
    const t = this.term.trim().toLowerCase();
    return t ? this.students().filter((s) => s.name.toLowerCase().includes(t) || (s.phone ?? '').includes(t)) : this.students();
  }
  courseTotal(c: Partial<Course>) {
    if (c.fee_type !== 'monthly') return Number(c.fee ?? 0);
    const months = c.duration_unit === 'months' ? Number(c.duration_value) : Math.ceil(Number(c.duration_value) / 4.33);
    return Number(c.fee ?? 0) * months;
  }
  /** one month's fee (4 weeks = 1 month, rounded to 100) – same rule as the server */
  autoBookingFee(c: Partial<Course>) {
    if (c.fee_type === 'monthly') return Number(c.fee ?? 0);
    const months = c.duration_unit === 'months' ? Number(c.duration_value) : Number(c.duration_value) / 4;
    return Math.min(Math.round(Number(c.fee ?? 0) / Math.max(months || 1, 1) / 100) * 100, this.courseTotal(c));
  }
  bookingFee(c: Course) {
    return c.booking_fee != null ? Math.min(Number(c.booking_fee), this.courseTotal(c)) : this.autoBookingFee(c);
  }
  editStudent(s: Student | null) {
    this.selected.set(null);
    this.deskTermsOpen.set(false);
    this.deskTermsSeen.set(false);
    this.deskAgree = false;
    const first = this.data.courses().find((c) => c.active);
    this.studentForm.set(s ? { ...s } : { status: 'active', start_date: ymd(new Date()), course_id: first?.id, total_fee: first ? this.courseTotal(first) : 0, teacher_id: null });
  }
  courseChanged(f: Partial<Student>) {
    const c = this.data.courses().find((x) => x.id === f.course_id);
    if (c && !f.id) f.total_fee = this.courseTotal(c);
  }
  async saveStudent(f: Partial<Student>) {
    if (!f.name?.trim() || !f.course_id) return this.ui.toast('Enter the name and course', 'danger');
    const dropped = f.status === 'dropped';
    if (!f.id && !this.deskAgree) return this.ui.toast('The student must read and agree to the terms and conditions first', 'danger');
    if (dropped && !f.end_reason?.trim()) return this.ui.toast('Please give the reason they dropped out', 'danger');
    try {
      await this.data.saveStudent({ ...f, ...(f.id ? {} : { terms_version: SCHOOL_TERMS_VERSION, terms_accepted_at: new Date().toISOString(), terms_accepted_by: this.auth.me()?.name ?? null }), name: f.name.trim(), total_fee: Number(f.total_fee), teacher_id: f.teacher_id || null,
        ...(f.status === 'active' ? { ended_at: null, end_reason: null }
          : { ended_at: f.ended_at || (dropped ? ymd(new Date()) : null), end_reason: f.end_reason?.trim() || null }) });
      this.studentForm.set(null);
      this.ui.toast('Student saved');
      this.load();
    } catch (e) {
      this.ui.error(e);
    }
  }
  openById(id: string) {
    const s = this.students().find((x) => x.id === id);
    if (s) void this.openStudent(s);
  }
  async openStudent(s: Student) {
    this.selected.set(s);
    this.att.set(null);
    try {
      this.feePayments.set(await this.data.studentPayments(s.id));
    } catch (e) {
      this.ui.error(e);
    }
    this.data.schoolAttendance(s.id).then((a) => this.selected()?.id === s.id && this.att.set(a)).catch(() => undefined);
  }
  /** owner / school staff correct one day */
  async fixDay(s: Student, e: { day: string; status: AttDay['status']; reason: string }) {
    try {
      this.att.set(await this.data.setSchoolAttendance(s.id, e.day, e.status, e.reason));
      this.ui.toast('Attendance updated', 'success');
      void this.load();
    } catch (err) {
      this.ui.error(err);
    }
  }
  async afterFee() {
    const id = this.selected()?.id;
    await this.load();
    const s = this.students().find((x) => x.id === id);
    if (s) this.openStudent(s);
  }
  editCourse(c: Course | null) {
    this.courseForm.set(c ? { ...c } : { fee_type: 'total', duration_unit: 'weeks', active: true, booking_fee: null });
  }
  async saveCourse(c: Partial<Course>) {
    if (!c.name?.trim() || !c.fee || !c.duration_value) return this.ui.toast('Enter name, fee and duration', 'danger');
    const bf = c.booking_fee === null || c.booking_fee === undefined || String(c.booking_fee).trim() === '' ? null : Number(c.booking_fee);
    if (bf !== null && (isNaN(bf) || bf < 0)) return this.ui.toast('Enter a booking fee of 0 or more, or leave it empty', 'danger');
    try {
      await this.data.saveCourse({ ...c, name: c.name.trim(), fee: Number(c.fee), duration_value: Number(c.duration_value), booking_fee: bf });
      this.courseForm.set(null);
      this.ui.toast('Course saved');
    } catch (e) {
      this.ui.error(e);
    }
  }
}

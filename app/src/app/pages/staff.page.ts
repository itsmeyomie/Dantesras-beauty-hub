import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonInput, IonItem, IonMenuButton, IonModal, IonSegment,
  IonSegmentButton, IonLabel, IonSelect, IonSelectOption, IonTitle, IonToggle, IonToolbar, ViewWillEnter,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import { addOutline } from 'ionicons/icons';
import { DataService } from '../core/data.service';
import { Staff, StaffBalance } from '../core/models';
import { NotConfiguredComponent } from '../core/not-configured.component';
import { PayBreakdownComponent } from '../core/pay-breakdown.component';
import { TimeOffComponent } from '../core/time-off.component';
import { KshPipe, Ui, addDays, startOfDay } from '../core/ui';

type Period = 'today' | 'week' | 'biweek' | 'month';

@Component({
  selector: 'app-staff',
  imports: [DatePipe, FormsModule, KshPipe, IonHeader, IonToolbar, IonButtons, IonMenuButton, IonTitle, IonContent, IonButton, IonIcon, IonModal, IonItem, IonInput, IonSelect, IonSelectOption, IonToggle, IonSegment, IonSegmentButton, IonLabel, NotConfiguredComponent, PayBreakdownComponent, TimeOffComponent],
  template: `
    <ion-header><ion-toolbar>
      <ion-buttons slot="start"><ion-menu-button></ion-menu-button></ion-buttons>
      <ion-title>Staff & commission</ion-title>
      <ion-buttons slot="end"><ion-button (click)="editStaff(null)"><ion-icon slot="start" name="add-outline"></ion-icon>Staff</ion-button></ion-buttons>
    </ion-toolbar></ion-header>
    <ion-content>
      <div class="page-wrap">
        <app-not-configured />
        <p class="muted small">Pay is worked out at checkout from each service's amounts (KSh). Tap a person to see every job, pay any amount, or (owner) change what someone gets.</p>
        @if (overlaps().length) {
          <div class="card" data-testid="overlaps" style="border-color:#d9a441">
            <strong>Records that share details</strong>
            <p class="muted small" style="margin:4px 0 8px">These were added before the one-account rule. They are left as they are; new accounts cannot repeat them.</p>
            @for (o of overlaps(); track $index) {
              <div class="small" style="overflow-wrap:anywhere">{{ o.a }} and {{ o.b }} – same {{ o.field }} ({{ o.value }})</div>
            }
          </div>
        }
        <div class="card team-list" data-testid="team-list">
          @if (!activeList().length) { <div class="empty">No staff yet.</div> }
          @for (b of activeList(); track b.staff_id) {
            <button class="tm" (click)="open(b)" data-testid="team-row">
              <span class="who"><strong>{{ b.name }}</strong><span class="muted small">Paid {{ b.payout_schedule }}</span></span>
              <span class="owed"><span class="muted small">Unpaid</span><strong [class.maroon]="b.unpaid > 0">{{ b.unpaid | ksh }}</strong></span>
              <span class="nums small muted">
                <span>Commission <b>{{ b.commission_total | ksh }}</b></span>
                <span>Transport <b>{{ b.transport_total | ksh }}</b></span>
                <span>Paid out <b>{{ b.paid_out | ksh }}</b></span>
              </span>
            </button>
          }
        </div>

        @if (formerList().length) {
          <button class="former-toggle" (click)="showFormer.set(!showFormer())" data-testid="former-toggle">
            {{ showFormer() ? 'Hide' : 'Show' }} former staff ({{ formerList().length }})
          </button>
          @if (showFormer()) {
            <div class="card team-list" data-testid="former-list">
              @for (b of formerList(); track b.staff_id) {
                <button class="tm" (click)="open(b)" style="opacity:.6" data-testid="former-row">
                  <span class="who"><strong>{{ b.name }}</strong>
                    <span class="muted small">Left {{ b.left_at | date: 'd MMM y' }}{{ b.left_reason ? ' – ' + b.left_reason : '' }}</span></span>
                  <span class="owed"><span class="muted small">Unpaid</span><strong [class.maroon]="b.unpaid > 0">{{ b.unpaid | ksh }}</strong></span>
                </button>
              }
            </div>
          }
        }
      </div>

      <!-- add / edit staff -->
      <ion-modal [isOpen]="!!form()" (didDismiss)="form.set(null)" class="wide">
        <ng-template>
          <ion-header><ion-toolbar><ion-title>{{ form()?.id ? 'Edit staff' : 'New staff' }}</ion-title></ion-toolbar></ion-header>
          <ion-content class="ion-padding">
            @if (form(); as f) {
              <div class="form-grid">
                <ion-item lines="none" class="field"><ion-input label="Name" labelPlacement="stacked" [(ngModel)]="f.name"></ion-input></ion-item>
                <ion-item lines="none" class="field"><ion-input label="Phone" labelPlacement="stacked" type="tel" [(ngModel)]="f.phone"></ion-input></ion-item>
                <ion-item lines="none" class="field">
                  <ion-select label="Roles" labelPlacement="stacked" [multiple]="true" [(ngModel)]="f.roles">
                    @for (r of data.roles(); track r.key) { <ion-select-option [value]="r.key">{{ r.name }}</ion-select-option> }
                  </ion-select>
                </ion-item>
                <ion-item lines="none" class="field">
                  <ion-select label="Payout schedule" labelPlacement="stacked" interface="popover" [(ngModel)]="f.payout_schedule">
                    <ion-select-option value="daily">Daily</ion-select-option>
                    <ion-select-option value="weekly">Weekly</ion-select-option>
                    <ion-select-option value="biweekly">Every 2 weeks</ion-select-option>
                    <ion-select-option value="monthly">Monthly</ion-select-option>
                  </ion-select>
                </ion-item>
                <ion-item lines="none" class="field"><ion-input label="Basic salary per period (optional)" labelPlacement="stacked" type="number" [(ngModel)]="f.basic_salary"></ion-input></ion-item>
                <ion-item lines="none" class="field"><ion-toggle [(ngModel)]="f.active">Active</ion-toggle></ion-item>
                @if (!f.active) {
                  <ion-item lines="none" class="field"><ion-input label="Why are they leaving? (optional)" labelPlacement="stacked" [(ngModel)]="f.left_reason"></ion-input></ion-item>
                }
              </div>
              <div class="row" style="margin-top:12px">
                <span class="spacer"></span>
                <ion-button fill="clear" color="medium" (click)="form.set(null)">Cancel</ion-button>
                <ion-button (click)="saveStaff(f)">Save</ion-button>
              </div>
            }
          </ion-content>
        </ng-template>
      </ion-modal>

      <!-- earnings statement -->
      <ion-modal [isOpen]="!!selected()" (didDismiss)="selected.set(null)" class="wide">
        <ng-template>
          <ion-header><ion-toolbar>
            <ion-title>{{ selected()?.name }}</ion-title>
            <ion-buttons slot="end"><ion-button (click)="editFromSelected()">Edit</ion-button><ion-button (click)="selected.set(null)">Close</ion-button></ion-buttons>
          </ion-toolbar></ion-header>
          <ion-content class="ion-padding">
            <ion-segment [(ngModel)]="period" (ionChange)="loadEarnings()">
              <ion-segment-button value="today"><ion-label>Today</ion-label></ion-segment-button>
              <ion-segment-button value="week"><ion-label>7 days</ion-label></ion-segment-button>
              <ion-segment-button value="biweek"><ion-label>14 days</ion-label></ion-segment-button>
              <ion-segment-button value="month"><ion-label>30 days</ion-label></ion-segment-button>
            </ion-segment>
            <div class="grid" style="margin-top:12px">
              <div class="card stat"><div class="label">Commission</div><div class="value">{{ sum('commission') | ksh }}</div></div>
              <div class="card stat"><div class="label">Transport</div><div class="value">{{ sum('transport') | ksh }}</div></div>
              <div class="card stat"><div class="label">Jobs</div><div class="value">{{ jobs() }}</div></div>
              <div class="card stat"><div class="label">Unpaid (all time)</div><div class="value maroon">{{ selected()?.unpaid | ksh }}</div></div>
            </div>
            @if (data.owner()) {
              <div class="card" style="margin-top:12px" data-testid="backdate-box">
                <ion-toggle [checked]="canBackdate()" (ionChange)="setBackdate($event.detail.checked)" data-testid="backdate-toggle">Can change the date of a sale</ion-toggle>
                <p class="muted small" style="margin:6px 0 0">Lets {{ selected()?.name }} put a late entry on the day it really happened, from the receipt. A reason is needed and you are told each time.</p>
              </div>
            }
            <app-time-off [staffId]="(selected()?.staff_id ?? '')" [self]="false" />
            <div class="section-title">Pay, jobs and payments</div>
            <app-pay-breakdown [staffId]="(selected()?.staff_id ?? '')" [name]="(selected()?.name ?? '')" [canPay]="true" [canAdjust]="data.owner()" (changed)="refreshSelected()" />
          </ion-content>
        </ng-template>
      </ion-modal>
    </ion-content>
  `,
  styles: `
    .team-list { padding: 4px 12px; }
    .tm { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 12px; width: 100%; text-align: left; background: none; border: 0;
      border-bottom: 1px solid rgba(0,0,0,.06); padding: 12px 2px; font: inherit; color: inherit; cursor: pointer; }
    .tm:last-child { border-bottom: 0; }
    .who { display: flex; flex-direction: column; min-width: 0; }
    .who strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .owed { display: flex; flex-direction: column; align-items: flex-end; }
    .owed strong { font-size: 1.05rem; }
    .nums { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 2px 14px; margin-top: 4px; }
    .nums b { color: #161214; font-weight: 600; }
    .former-toggle { display: block; width: 100%; text-align: left; background: none; border: 0; font: inherit; color: #8a7f78;
      padding: 10px 2px; margin: 4px 0; cursor: pointer; }
  `,
})
export class StaffPage implements ViewWillEnter {
  readonly data = inject(DataService);
  private ui = inject(Ui);
  readonly balances = signal<StaffBalance[]>([]);
  readonly form = signal<Partial<Staff> | null>(null);
  readonly selected = signal<StaffBalance | null>(null);
  readonly earnings = signal<Awaited<ReturnType<DataService['staffEarnings']>>>([]);
  readonly payouts = signal<Awaited<ReturnType<DataService['staffPayouts']>>>([]);
  readonly overlaps = signal<{ field: string; a: string; b: string; value: string }[]>([]);
  readonly backdateIds = signal<string[]>([]);
  readonly showFormer = signal(false);
  readonly activeList = computed(() => this.balances().filter((b) => b.active));
  readonly formerList = computed(() => this.balances().filter((b) => !b.active));
  period: Period = 'week';

  canBackdate() {
    return this.backdateIds().includes(this.selected()?.staff_id ?? '');
  }
  async setBackdate(on: boolean) {
    const id = this.selected()?.staff_id;
    if (!id || on === this.canBackdate()) return;
    try {
      await this.data.rpc('backdate_set', { p_staff: id, p_allowed: on });
      this.backdateIds.update((l) => (on ? [...l, id] : l.filter((x) => x !== id)));
      this.ui.toast(on ? 'Allowed to change sale dates' : 'No longer allowed to change sale dates');
    } catch (e) {
      this.ui.error(e);
    }
  }

  constructor() {
    addIcons({ addOutline });
  }
  ionViewWillEnter() {
    this.load();
  }
  async load() {
    if (!this.data.configured) return;
    try {
      this.balances.set(await this.data.staffBalances());
      this.overlaps.set(await this.data.rpc<{ field: string; a: string; b: string; value: string }[]>('account_overlaps', {}).catch(() => []));
      if (this.data.owner()) this.backdateIds.set(await this.data.rpc<string[]>('backdate_list', {}).catch(() => []));
    } catch (e) {
      this.ui.error(e);
    }
  }
  editStaff(s: Staff | null) {
    this.form.set(s ? { ...s } : { roles: ['stylist'], payout_schedule: 'weekly', basic_salary: 0, active: true });
  }
  editFromSelected() {
    const s = this.data.staff().find((x) => x.id === this.selected()?.staff_id);
    this.selected.set(null);
    if (s) this.editStaff(s);
  }
  async saveStaff(f: Partial<Staff>) {
    if (!f.name?.trim()) return this.ui.toast('Enter a name', 'danger');
    try {
      await this.data.saveStaff({ ...f, name: f.name.trim(), basic_salary: Number(f.basic_salary ?? 0) });
      if (f.id && !f.active && f.left_reason?.trim()) await this.data.staffSetLeftReason(f.id, f.left_reason.trim());
      this.form.set(null);
      this.ui.toast('Staff saved');
      this.load();
    } catch (e) {
      this.ui.error(e);
    }
  }
  open(b: StaffBalance) {
    this.selected.set(b);
    this.period = ({ daily: 'today', weekly: 'week', biweekly: 'biweek', monthly: 'month' } as Record<string, Period>)[b.payout_schedule] ?? 'week';
    this.loadEarnings();
  }
  async loadEarnings() {
    const s = this.selected();
    if (!s) return;
    const days = { today: 0, week: 6, biweek: 13, month: 29 }[this.period];
    const from = addDays(startOfDay(new Date()), -days).toISOString();
    const to = addDays(startOfDay(new Date()), 1).toISOString();
    try {
      const [e, p] = await Promise.all([this.data.staffEarnings(s.staff_id, from, to), this.data.staffPayouts(s.staff_id)]);
      this.earnings.set(e);
      this.payouts.set(p);
    } catch (err) {
      this.ui.error(err);
    }
  }
  sum(kind: string) {
    return this.earnings().filter((e) => e.kind === kind).reduce((a, e) => a + Number(e.amount), 0);
  }
  jobs() {
    return new Set(this.earnings().map((e) => e.sales.sold_at)).size;
  }
  async refreshSelected() {
    const id = this.selected()?.staff_id;
    await this.load();
    const b = this.balances().find((x) => x.staff_id === id);
    if (b) this.selected.set(b);
    this.loadEarnings();
  }
}

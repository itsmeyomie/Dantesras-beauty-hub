import { DatePipe } from '@angular/common';
import { Component, OnDestroy, OnInit, computed, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DataService } from './data.service';
import { PAY_METHODS, methodLabel } from './models';
import { Ledger, LedgerLine, PayService, buildLedger } from './pay.service';
import { KshPipe, Ui } from './ui';

type Tab = 'unpaid' | 'all' | 'payments';

/**
 * One person's pay: unpaid now, earned and paid all time, every job that makes it up,
 * and every payment with the jobs it covered. The owner can change a job or add a bonus / deduction;
 * whoever runs the Team screen can pay any amount.
 */
@Component({
  selector: 'app-pay-breakdown',
  imports: [DatePipe, FormsModule, KshPipe],
  template: `
    <div class="pb" data-testid="pay-breakdown">
      <div class="sum">
        <div class="box main"><span>Unpaid now</span>
          <b data-testid="pb-unpaid">{{ (ledger()?.unpaid ?? 0) < 0 ? 'Paid ahead ' : '' }}{{ abs(ledger()?.unpaid ?? 0) | ksh }}</b></div>
        <div class="box"><span>Earned all time</span><b data-testid="pb-earned">{{ ledger()?.earned ?? 0 | ksh }}</b></div>
        <div class="box"><span>Paid to {{ self() ? 'me' : 'them' }} all time</span><b data-testid="pb-paid">{{ ledger()?.paidOut ?? 0 | ksh }}</b></div>
      </div>

      @if (canPay()) {
        <div class="card-ish pay" data-testid="pb-pay">
          <div class="ttl">Pay {{ name() || 'staff' }}</div>
          <div class="row">
            <label>Amount (KSh)<input type="number" min="1" inputmode="numeric" [(ngModel)]="pay.amount" data-testid="pb-pay-amount" /></label>
            <label>Type<select [(ngModel)]="pay.kind" data-testid="pb-pay-kind">
              <option value="payout">Pay what she earned</option><option value="advance">Advance</option></select></label>
            <label>Method<select [(ngModel)]="pay.method" data-testid="pb-pay-method">
              @for (m of methods; track m.value) { <option [value]="m.value">{{ m.label }}</option> }</select></label>
          </div>
          <label class="wide">Note (optional)<input [(ngModel)]="pay.note" data-testid="pb-pay-note" /></label>
          <div class="row end">
            @if ((ledger()?.unpaid ?? 0) > 0) { <button class="link" (click)="fillAll()">Fill all unpaid ({{ ledger()!.unpaid | ksh }})</button> }
            <button class="btn" [disabled]="busy()" (click)="savePay()" data-testid="pb-pay-save">Pay</button>
          </div>
        </div>
      }
      @if (canAdjust()) {
        @if (extraOpen()) {
          <div class="card-ish" data-testid="pb-extra">
            <div class="ttl">Bonus or deduction</div>
            <div class="row">
              <label>Type<select [(ngModel)]="extra.sign" data-testid="pb-extra-sign"><option value="+">Bonus (add)</option><option value="-">Deduction (take off)</option></select></label>
              <label>Amount (KSh)<input type="number" min="1" inputmode="numeric" [(ngModel)]="extra.amount" data-testid="pb-extra-amount" /></label>
            </div>
            <label class="wide">Reason<input [(ngModel)]="extra.reason" data-testid="pb-extra-reason" /></label>
            <div class="row end"><button class="link" (click)="extraOpen.set(false)">Cancel</button>
              <button class="btn" [disabled]="busy()" (click)="saveExtra()" data-testid="pb-extra-save">Save</button></div>
          </div>
        } @else {
          <button class="link add" (click)="extraOpen.set(true)" data-testid="pb-extra-open">+ Bonus or deduction</button>
        }
      }

      <div class="tabs">
        <button [class.on]="tab() === 'unpaid'" (click)="tab.set('unpaid')" data-testid="pb-tab-unpaid">Unpaid ({{ unpaidLines().length }})</button>
        <button [class.on]="tab() === 'all'" (click)="tab.set('all')" data-testid="pb-tab-all">All jobs</button>
        <button [class.on]="tab() === 'payments'" (click)="tab.set('payments')" data-testid="pb-tab-payments">Payments</button>
      </div>

      @if (tab() !== 'payments') {
        <div class="list" data-testid="pb-lines">
          @for (l of shown(); track l.key) {
            <div class="line" data-testid="pb-line">
              <div class="top">
                <div class="what">
                  @if (l.job; as j) {
                    <b>{{ j.items.join(', ') || 'Service' }}</b>
                    <span class="muted">{{ j.client }} · {{ j.sold_at | date: 'EEE d MMM, HH:mm' }} · {{ j.part === 'finisher' ? 'Finisher' : 'Main stylist' }}
                      @if (j.shared_with.length) { · shared with {{ j.shared_with.join(', ') }} }</span>
                    @if (j.transport > 0) { <span class="muted">incl. transport {{ j.transport | ksh }}</span> }
                    @for (c of j.changes; track c.at) {
                      <span class="chg">Changed {{ c.old ?? 0 | ksh }} → {{ c.new ?? 0 | ksh }} · {{ c.reason }} ({{ c.by || 'owner' }}, {{ c.at | date: 'd MMM' }})</span>
                    }
                  } @else if (l.extra; as x) {
                    <b>{{ x.amount > 0 ? 'Bonus' : 'Deduction' }}</b>
                    <span class="muted">{{ x.reason }} · {{ x.at | date: 'EEE d MMM' }}</span>
                  }
                </div>
                <div class="amt">
                  <b [class.neg]="l.amount < 0" data-testid="pb-line-amount">{{ l.amount < 0 ? '− ' : '' }}{{ abs(l.amount) | ksh }}</b>
                  @if (l.amount >= 0) {
                    <span class="pill" [class.paid]="l.status === 'paid'" [class.part]="l.status === 'part'">
                      {{ l.status === 'paid' ? 'Paid' : l.status === 'part' ? 'Part paid' : 'Unpaid' }}</span>
                  }
                </div>
              </div>
              @if (canAdjust() && l.job) {
                @if (editing() === l.key) {
                  <div class="edit" data-testid="pb-edit">
                    <label>New amount (KSh)<input type="number" min="0" inputmode="numeric" [(ngModel)]="edit.amount" data-testid="pb-edit-amount" /></label>
                    <label class="wide">Reason<input [(ngModel)]="edit.reason" data-testid="pb-edit-reason" /></label>
                    @if (l.status !== 'unpaid') { <span class="muted small">Already paid: the difference goes onto the next pay.</span> }
                    <div class="row end"><button class="link" (click)="editing.set(null)">Cancel</button>
                      <button class="btn" [disabled]="busy()" (click)="saveEdit(l)" data-testid="pb-edit-save">Save</button></div>
                  </div>
                } @else {
                  <button class="link small" (click)="startEdit(l)" data-testid="pb-change">Change amount</button>
                }
              }
            </div>
          } @empty { <div class="empty">{{ tab() === 'unpaid' ? 'Nothing unpaid. All paid up.' : 'No jobs yet.' }}</div> }
        </div>
      } @else {
        <div class="list" data-testid="pb-payments">
          @for (p of payouts(); track p.id) {
            <div class="line" data-testid="pb-payment">
              <button class="top plain" (click)="openPay.set(openPay() === p.id ? null : p.id)">
                <div class="what"><b>{{ p.kind === 'advance' ? 'Advance' : p.kind === 'bonus' ? 'Bonus (record only)' : 'Payment' }}</b>
                  <span class="muted">{{ p.paid_at | date: 'EEE d MMM y, HH:mm' }} · {{ label(p.method) }}{{ p.note ? ' · ' + p.note : '' }}</span></div>
                <div class="amt"><b>{{ p.amount | ksh }}</b><span class="muted small">{{ openPay() === p.id ? 'Hide' : 'What it paid' }}</span></div>
              </button>
              @if (openPay() === p.id) {
                <div class="covered" data-testid="pb-covered">
                  @for (c of ledger()?.covered?.[p.id] ?? []; track c.key) {
                    <div><span>{{ c.job ? (c.job.items.join(', ') + ' · ' + c.job.client) : (c.extra?.reason || 'Bonus') }}</span><b>{{ c.amount | ksh }}</b></div>
                  } @empty { <div class="muted">Paid ahead (no jobs yet).</div> }
                </div>
              }
            </div>
          } @empty { <div class="empty">No payments yet.</div> }
        </div>
      }
    </div>
  `,
  styles: `
    .pb { display: flex; flex-direction: column; gap: 12px; }
    .sum { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
    .box { background: #fff; border: 1px solid rgba(0,0,0,.08); border-radius: 14px; padding: 10px 12px; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .box span { font-size: .72rem; color: #6b6266; }
    .box b { font-size: 1.02rem; color: #161214; overflow-wrap: anywhere; }
    .box.main { background: #7b1e2e; border-color: #7b1e2e; }
    .box.main span, .box.main b { color: #f6e7c8; }
    .card-ish { background: #fff; border: 1px solid rgba(0,0,0,.08); border-radius: 14px; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
    .ttl { font-weight: 600; }
    .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-end; }
    .row.end { justify-content: flex-end; }
    label { display: flex; flex-direction: column; gap: 3px; font-size: .74rem; color: #6b6266; flex: 1 1 110px; min-width: 0; }
    label.wide { flex-basis: 100%; }
    input, select { font: inherit; font-size: .95rem; color: #161214; padding: 9px 10px; border: 1px solid rgba(0,0,0,.18); border-radius: 10px; background: #fff; width: 100%; box-sizing: border-box; }
    .btn { background: #7b1e2e; color: #fff; border: 0; border-radius: 999px; padding: 10px 22px; font: inherit; font-weight: 600; cursor: pointer; }
    .btn[disabled] { opacity: .5; }
    .link { background: none; border: 0; color: #7b1e2e; font: inherit; font-weight: 600; cursor: pointer; padding: 6px 0; text-align: left; }
    .link.add { align-self: flex-start; }
    .small { font-size: .8rem; }
    .tabs { display: flex; gap: 6px; flex-wrap: wrap; }
    .tabs button { border: 1px solid rgba(0,0,0,.14); background: #fff; border-radius: 999px; padding: 7px 14px; font: inherit; font-size: .85rem; cursor: pointer; color: #161214; }
    .tabs button.on { background: #161214; color: #fff; border-color: #161214; }
    .list { display: flex; flex-direction: column; gap: 8px; }
    .line { background: #fff; border: 1px solid rgba(0,0,0,.08); border-radius: 14px; padding: 10px 12px; }
    .top { display: flex; gap: 10px; justify-content: space-between; align-items: flex-start; width: 100%; }
    .top.plain { background: none; border: 0; padding: 0; font: inherit; color: inherit; text-align: left; cursor: pointer; }
    .what { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .what b { overflow-wrap: anywhere; }
    .muted { color: #6b6266; font-size: .8rem; }
    .chg { font-size: .76rem; color: #8a5a00; background: #fff6e0; border-radius: 8px; padding: 2px 6px; margin-top: 2px; }
    .amt { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; flex: none; }
    .amt b.neg { color: #b3261e; }
    .pill { font-size: .7rem; border-radius: 999px; padding: 2px 8px; background: #fde8ea; color: #7b1e2e; }
    .pill.paid { background: #e5f4ea; color: #1d6b3a; }
    .pill.part { background: #fff1d6; color: #8a5a00; }
    .edit { border-top: 1px dashed rgba(0,0,0,.12); margin-top: 8px; padding-top: 8px; display: flex; flex-wrap: wrap; gap: 8px; }
    .covered { border-top: 1px dashed rgba(0,0,0,.12); margin-top: 8px; padding-top: 6px; display: flex; flex-direction: column; gap: 4px; font-size: .84rem; }
    .covered div { display: flex; justify-content: space-between; gap: 8px; }
    .empty { color: #6b6266; padding: 14px; text-align: center; }
    @media (max-width: 420px) { .sum { grid-template-columns: 1fr 1fr; } .box.main { grid-column: 1 / -1; } }
  `,
})
export class PayBreakdownComponent implements OnInit, OnDestroy {
  private pays = inject(PayService);
  private data = inject(DataService);
  private ui = inject(Ui);
  readonly staffId = input.required<string>();
  readonly name = input('');
  readonly self = input(false);
  readonly canPay = input(false);
  readonly canAdjust = input(false);
  /** reload every few seconds (the staff member's own screen) */
  readonly live = input(false);
  readonly changed = output<void>();

  readonly ledger = signal<Ledger | null>(null);
  readonly payouts = signal<{ id: string; kind: string; amount: number; method: string; paid_at: string; note: string | null }[]>([]);
  readonly tab = signal<Tab>('unpaid');
  readonly busy = signal(false);
  readonly editing = signal<string | null>(null);
  readonly extraOpen = signal(false);
  readonly openPay = signal<string | null>(null);
  readonly methods = [...PAY_METHODS];
  readonly label = methodLabel;
  readonly unpaidLines = computed(() => (this.ledger()?.lines ?? []).filter((l) => l.amount > 0 && l.status !== 'paid'));
  readonly shown = computed(() => (this.tab() === 'unpaid' ? this.unpaidLines() : this.ledger()?.lines ?? []));
  pay = { amount: null as number | null, kind: 'payout', method: 'cash', note: '' };
  edit = { amount: null as number | null, reason: '' };
  extra = { sign: '+', amount: null as number | null, reason: '' };
  private timer?: ReturnType<typeof setInterval>;

  constructor() {
    effect(() => {
      this.staffId();
      void this.load();
    });
  }
  ngOnInit() {
    if (this.live()) this.timer = setInterval(() => { if (!document.hidden) void this.load(true); }, 8000);
  }
  ngOnDestroy() {
    clearInterval(this.timer);
  }
  abs(n: number) {
    return Math.abs(Number(n) || 0);
  }

  async load(quiet = false) {
    const id = this.staffId();
    if (!id) return;
    try {
      const d = await this.pays.breakdown(id);
      const l = buildLedger(d);
      const before = this.ledger();
      this.ledger.set(l);
      this.payouts.set([...d.payouts].reverse());
      if (before && (before.unpaid !== l.unpaid || before.earned !== l.earned)) this.changed.emit();
    } catch (e) {
      if (!quiet) this.ui.error(e);
    }
  }
  fillAll() {
    this.pay.amount = Math.max(0, this.ledger()?.unpaid ?? 0);
  }
  async savePay() {
    const amt = Number(this.pay.amount);
    if (!amt || amt <= 0) return this.ui.toast('Type the amount you paid', 'danger');
    const unpaid = this.ledger()?.unpaid ?? 0;
    const after = unpaid - amt;
    const msg = `${this.name() || 'This person'}: KSh ${amt.toLocaleString('en-KE')} by ${methodLabel(this.pay.method)}.\n`
      + (after > 0 ? `KSh ${after.toLocaleString('en-KE')} will still be unpaid.` : after === 0 ? 'Unpaid goes to KSh 0.' : `That is KSh ${(-after).toLocaleString('en-KE')} more than unpaid: it counts as paid ahead.`);
    if (!(await this.ui.confirm('Record this payment?', msg, 'Pay'))) return;
    this.busy.set(true);
    try {
      await this.data.addPayout({ staff_id: this.staffId(), kind: this.pay.kind, amount: amt, method: this.pay.method, note: this.pay.note.trim() || undefined });
      this.ui.toast('Payment recorded');
      this.pay = { amount: null, kind: 'payout', method: this.pay.method, note: '' };
      await this.load();
      this.changed.emit();
    } catch (e) {
      this.ui.error(e);
    } finally {
      this.busy.set(false);
    }
  }
  startEdit(l: LedgerLine) {
    this.edit = { amount: l.amount, reason: '' };
    this.editing.set(l.key);
  }
  async saveEdit(l: LedgerLine) {
    if (!l.job) return;
    const amt = Number(this.edit.amount);
    if (this.edit.amount === null || isNaN(amt) || amt < 0) return this.ui.toast('Type the new amount (0 or more)', 'danger');
    if (!this.edit.reason.trim()) return this.ui.toast('Give a reason', 'danger');
    this.busy.set(true);
    try {
      await this.pays.setJob(this.staffId(), l.job.sale_id, amt, this.edit.reason.trim());
      this.ui.toast('Amount changed');
      this.editing.set(null);
      await this.load();
      this.changed.emit();
    } catch (e) {
      this.ui.error(e);
    } finally {
      this.busy.set(false);
    }
  }
  async saveExtra() {
    const amt = Number(this.extra.amount);
    if (!amt || amt <= 0) return this.ui.toast('Type an amount', 'danger');
    if (!this.extra.reason.trim()) return this.ui.toast('Give a reason', 'danger');
    this.busy.set(true);
    try {
      await this.pays.extra(this.staffId(), this.extra.sign === '-' ? -amt : amt, this.extra.reason.trim());
      this.ui.toast(this.extra.sign === '-' ? 'Deduction saved' : 'Bonus saved');
      this.extra = { sign: '+', amount: null, reason: '' };
      this.extraOpen.set(false);
      await this.load();
      this.changed.emit();
    } catch (e) {
      this.ui.error(e);
    } finally {
      this.busy.set(false);
    }
  }
}

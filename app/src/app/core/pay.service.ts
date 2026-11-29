import { Injectable, inject } from '@angular/core';
import { DataService } from './data.service';

/** Staff pay: job-by-job breakdown, owner changes, payments. Everything comes from database functions. */
export interface PayChange { old: number | null; new: number | null; reason: string; at: string; by: string | null; }
export interface PayJob {
  sale_id: string; receipt_no: string; sold_at: string; client: string; part: 'main' | 'finisher';
  items: string[]; shared_with: string[]; commission: number; transport: number; adjusted: number; changes: PayChange[];
}
export interface PayExtra { id: string; amount: number; reason: string; at: string; by: string | null; }
export interface PayPayout { id: string; kind: 'payout' | 'advance' | 'bonus'; amount: number; method: string; paid_at: string; note: string | null; }
export interface PayBreakdownData { jobs: PayJob[]; extras: PayExtra[]; payouts: PayPayout[]; }

/** One line of what someone earned (a job, a bonus or a deduction) and how much of it is paid. */
export interface LedgerLine {
  key: string; at: string; type: 'job' | 'extra'; amount: number; paid: number; job?: PayJob; extra?: PayExtra;
  status: 'paid' | 'part' | 'unpaid';
}
export interface Ledger {
  lines: LedgerLine[];            // newest first
  earned: number; paidOut: number; unpaid: number;
  covered: Record<string, LedgerLine[]>;   // payout id → the lines it paid
}

/** Payments pay the oldest work first. */
export function buildLedger(d: PayBreakdownData): Ledger {
  const lines: LedgerLine[] = [
    ...d.jobs.map((j) => ({ key: 'j' + j.sale_id, at: j.sold_at, type: 'job' as const, job: j,
      amount: round(Number(j.commission) + Number(j.transport) + Number(j.adjusted)), paid: 0, status: 'unpaid' as const })),
    ...d.extras.map((x) => ({ key: 'x' + x.id, at: x.at, type: 'extra' as const, extra: x, amount: round(Number(x.amount)), paid: 0, status: 'unpaid' as const })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const earned = round(lines.reduce((a, l) => a + l.amount, 0));
  const pays = d.payouts.filter((p) => p.kind !== 'bonus').sort((a, b) => a.paid_at.localeCompare(b.paid_at));
  const paidOut = round(pays.reduce((a, p) => a + Number(p.amount), 0));
  const covered: Record<string, LedgerLine[]> = {};

  // deductions lower what is owed: take them off the oldest positive lines first
  const owed = lines.map((l) => Math.max(0, l.amount));
  let minus = lines.reduce((a, l) => a + Math.min(0, l.amount), 0) * -1;
  for (let i = 0; i < owed.length && minus > 0; i++) {
    const t = Math.min(owed[i], minus);
    owed[i] -= t;
    minus -= t;
  }
  let i = 0;
  for (const p of pays) {
    let left = Number(p.amount);
    covered[p.id] = [];
    while (left > 0.001 && i < lines.length) {
      const need = owed[i] - lines[i].paid;
      if (need <= 0.001) { i++; continue; }
      const t = Math.min(need, left);
      lines[i].paid = round(lines[i].paid + t);
      left -= t;
      covered[p.id].push(lines[i]);
      if (owed[i] - lines[i].paid <= 0.001) i++;
    }
  }
  for (let k = 0; k < lines.length; k++) {
    const l = lines[k];
    l.status = owed[k] - l.paid <= 0.001 ? 'paid' : l.paid > 0 ? 'part' : 'unpaid';
  }
  return { lines: lines.reverse(), earned, paidOut, unpaid: round(earned - paidOut), covered };
}

function round(n: number) {
  return Math.round(n * 100) / 100;
}

@Injectable({ providedIn: 'root' })
export class PayService {
  private data = inject(DataService);
  breakdown(staffId: string) { return this.data.rpc<PayBreakdownData>('pay_breakdown', { p_staff: staffId }); }
  /** owner: set one job to a new amount */
  setJob(staffId: string, saleId: string, newAmount: number, reason: string) {
    return this.data.rpc<{ id: string; change: number }>('pay_adjust', { p: { staff_id: staffId, sale_id: saleId, new_amount: newAmount, reason } });
  }
  /** owner: bonus (+) or deduction (−) */
  extra(staffId: string, amount: number, reason: string) {
    return this.data.rpc<{ id: string; change: number }>('pay_adjust', { p: { staff_id: staffId, amount, reason } });
  }
}

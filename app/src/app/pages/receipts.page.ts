import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  IonButtons, IonContent, IonHeader, IonLabel, IonMenuButton, IonSearchbar, IonSegment, IonSegmentButton, IonTitle, IonToolbar, ViewWillEnter,
} from '@ionic/angular';
import { DataService } from '../core/data.service';
import { NotConfiguredComponent } from '../core/not-configured.component';
import { ReceiptRow } from '../core/receipt';
import { ReceiptSheetComponent } from '../core/receipt-sheet.component';
import { KshPipe, Ui, addDays, startOfDay, ymd } from '../core/ui';

type Range = 'today' | 'yesterday' | 'week' | 'month';

/** Every staff member: find any sale's receipt (by day, receipt number or client name) and send / print it. */
@Component({
  selector: 'app-receipts',
  imports: [DatePipe, FormsModule, KshPipe, NotConfiguredComponent, ReceiptSheetComponent, IonHeader, IonToolbar, IonButtons, IonMenuButton, IonTitle, IonContent,
    IonSearchbar, IonSegment, IonSegmentButton, IonLabel],
  template: `
    <ion-header><ion-toolbar>
      <ion-buttons slot="start"><ion-menu-button></ion-menu-button></ion-buttons>
      <ion-title>Receipts</ion-title>
    </ion-toolbar></ion-header>
    <ion-content>
      <div class="page-wrap">
        <app-not-configured />
        <ion-searchbar placeholder="Receipt number or client name" [debounce]="350" [(ngModel)]="term" (ionInput)="load()" data-testid="receipt-search"></ion-searchbar>
        @if (!term.trim()) {
          <ion-segment [(ngModel)]="range" (ionChange)="load()">
            <ion-segment-button value="today"><ion-label>Today</ion-label></ion-segment-button>
            <ion-segment-button value="yesterday"><ion-label>Yesterday</ion-label></ion-segment-button>
            <ion-segment-button value="week"><ion-label>7 days</ion-label></ion-segment-button>
            <ion-segment-button value="month"><ion-label>30 days</ion-label></ion-segment-button>
          </ion-segment>
        }
        <div class="card list" data-testid="receipt-list">
          @for (r of rows(); track r.id) {
            <button class="rw" (click)="open.set(r.id)" data-testid="receipt-row">
              <span class="who"><strong>{{ r.client }}</strong><span class="muted small">{{ r.receipt_no }} · {{ r.sold_at | date: 'EEE d MMM, HH:mm' }}</span></span>
              <span class="amt"><strong [class.void]="r.status === 'void'">{{ r.total | ksh }}</strong>
                <span class="muted small">{{ r.status === 'void' ? 'Void' : r.balance > 0 ? 'Owes ' + (r.balance | ksh) : 'Paid' }}</span></span>
            </button>
          } @empty { <div class="empty">{{ loading() ? 'Loading…' : 'No sales here.' }}</div> }
        </div>
      </div>
      <app-receipt-sheet [saleId]="open()" (closed)="open.set(null)" />
    </ion-content>
  `,
  styles: `
    .list { padding: 4px 12px; margin-top: 10px; }
    .rw { display: flex; justify-content: space-between; gap: 12px; width: 100%; background: none; border: 0; border-bottom: 1px solid rgba(0,0,0,.06);
      padding: 12px 2px; font: inherit; color: inherit; text-align: left; cursor: pointer; }
    .rw:last-child { border-bottom: 0; }
    .who { display: flex; flex-direction: column; min-width: 0; } .who strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .amt { display: flex; flex-direction: column; align-items: flex-end; flex: none; }
    .void { text-decoration: line-through; color: #8a8085; }
  `,
})
export class ReceiptsPage implements ViewWillEnter {
  private data = inject(DataService);
  private ui = inject(Ui);
  readonly rows = signal<ReceiptRow[]>([]);
  readonly open = signal<string | null>(null);
  readonly loading = signal(false);
  range: Range = 'today';
  term = '';

  ionViewWillEnter() {
    const id = new URLSearchParams(location.search).get('sale');
    if (id) this.open.set(id);
    void this.load();
  }
  async load() {
    if (!this.data.configured) return;
    const today = startOfDay(new Date());
    const [from, to] = {
      today: [today, today], yesterday: [addDays(today, -1), addDays(today, -1)],
      week: [addDays(today, -6), today], month: [addDays(today, -29), today],
    }[this.range];
    this.loading.set(true);
    try {
      this.rows.set(await this.data.receiptList(ymd(from), ymd(to), this.term.trim()));
    } catch (e) {
      this.ui.error(e);
    } finally {
      this.loading.set(false);
    }
  }
}

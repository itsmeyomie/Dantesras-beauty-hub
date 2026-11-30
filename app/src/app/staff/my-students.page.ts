import { Component, computed, inject, signal } from '@angular/core';
import { IonContent, IonIcon, IonRefresher, IonRefresherContent, ViewWillEnter } from '@ionic/angular';
import { addIcons } from 'ionicons';
import { callOutline, ribbonOutline } from 'ionicons/icons';
import { AttendanceListComponent, CourseProgressComponent } from '../core/course-progress.component';
import { DataService } from '../core/data.service';
import { AttDay } from '../core/models';
import { Ui } from '../core/ui';
import { StaffHeaderComponent } from './staff-header.component';

type Row = Awaited<ReturnType<DataService['myStudents']>>[number];

/** A teacher (stylist or tutor) sees the students the owner gave them: they learn while she works on real clients. */
@Component({
  selector: 'app-my-students',
  host: { class: 'portal' },
  imports: [IonContent, CourseProgressComponent, AttendanceListComponent, IonIcon, IonRefresher, IonRefresherContent, StaffHeaderComponent],
  template: `
    <ion-content>
      <ion-refresher slot="fixed" (ionRefresh)="refresh($event)"><ion-refresher-content></ion-refresher-content></ion-refresher>
      <div class="p-wrap">
        <app-staff-header />
        <h1 class="p-display">My <strong>students</strong></h1>
        <p class="p-muted p-small">Students the school gave you. They learn with you while you work on real clients.</p>
        @if (loaded()) {
          @for (s of current(); track s.id) {
            <div class="p-card" data-testid="my-student">
              <div class="p-row"><ion-icon name="ribbon-outline" style="font-size:22px;color:var(--p-maroon)"></ion-icon>
                <div class="p-spacer"><div style="font-weight:700">{{ s.name }}</div>
                  <div class="p-muted p-small">{{ s.course }}</div></div>
                @if (s.phone) { <a class="p-btn ghost" style="padding:8px 12px" [href]="'tel:' + s.phone" aria-label="Call"><ion-icon name="call-outline"></ion-icon></a> }
              </div>
              <app-course-progress [start]="s.start_date" [finish]="s.finish_date" [phase]="s.phase" [status]="s.status" [att]="s.attendance" [showToday]="true" />
              @if (s.phase && s.phase !== 'upcoming') {
                <button class="p-link" (click)="toggle(s.id)" data-testid="att-toggle">{{ open() === s.id ? 'Hide attendance' : 'Attendance' }}</button>
                @if (open() === s.id) { <app-attendance-list [days]="days()" [canEdit]="true" (fix)="fixDay(s.id, $event)" /> }
              }
            </div>
          } @empty {
            <div class="p-card p-center p-muted" data-testid="my-students-empty">No students yet. When the owner gives you a student, they show here.</div>
          }
          @if (past().length) {
            <div class="p-h2">Finished</div>
            @for (s of past(); track s.id) {
              <div class="p-card" style="opacity:.6"><div style="font-weight:700">{{ s.name }}</div>
                <div class="p-muted p-small">{{ s.course }} · {{ s.status }}</div></div>
            }
          }
        } @else {
          @for (i of [1, 2]; track i) { <div class="p-skeleton" style="height:76px;margin-bottom:12px"></div> }
        }
      </div>
    </ion-content>
  `,
})
export class MyStudentsPage implements ViewWillEnter {
  private data = inject(DataService);
  private ui = inject(Ui);
  readonly rows = signal<Row[]>([]);
  readonly loaded = signal(false);
  readonly open = signal<string | null>(null);
  readonly days = signal<AttDay[]>([]);
  readonly current = computed(() => this.rows().filter((s) => s.status === 'active'));
  readonly past = computed(() => this.rows().filter((s) => s.status !== 'active'));

  constructor() {
    addIcons({ callOutline, ribbonOutline });
  }
  ionViewWillEnter() {
    void this.load();
  }
  async load() {
    try {
      this.rows.set(await this.data.myStudents());
    } catch (e) {
      this.ui.error(e);
    } finally {
      this.loaded.set(true);
    }
  }
  async refresh(ev: Event) {
    await this.load();
    (ev.target as HTMLIonRefresherElement).complete();
  }
  async toggle(id: string) {
    if (this.open() === id) { this.open.set(null); return; }
    this.days.set([]);
    this.open.set(id);
    try { this.days.set((await this.data.schoolAttendance(id)).days); } catch (e) { this.ui.error(e); }
  }
  /** the teacher corrects a day, e.g. the student came but forgot to press Present */
  async fixDay(id: string, e: { day: string; status: AttDay['status']; reason: string }) {
    try {
      this.days.set((await this.data.setSchoolAttendance(id, e.day, e.status, e.reason)).days);
      this.ui.toast('Attendance updated', 'success');
      void this.load();
    } catch (err) {
      this.ui.error(err);
    }
  }
}

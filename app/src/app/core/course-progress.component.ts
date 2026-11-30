import { DatePipe } from '@angular/common';
import { Component, computed, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AttDay, AttSummary, CoursePhase } from './models';

const DAY = 86400_000;
const parse = (d: string) => new Date(d.slice(0, 10) + 'T00:00:00');
/** today in Kenya, as yyyy-mm-dd */
export function kenyaToday(): string {
  return new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
}

/** phase from dates when the server did not send one (older database) */
export function phaseOf(start: string, finish: string | null | undefined, status: string, today = kenyaToday()): CoursePhase {
  if (status === 'completed' || status === 'dropped') return status;
  if (today < start.slice(0, 10)) return 'upcoming';
  if (finish && today > finish.slice(0, 10)) return 'finished';
  return 'in_progress';
}

/**
 * Where a student is in the course: "Expected to start …", "In progress · week 3 of 13 · expected to
 * finish …", "Course time completed" – plus the attendance counts.
 */
@Component({
  selector: 'app-course-progress',
  imports: [DatePipe],
  template: `
    <div class="cp" [class]="'cp ' + ph()" data-testid="course-progress">
      @switch (ph()) {
        @case ('upcoming') {
          <div class="line"><span class="tag up" data-testid="cp-phase">Expected to start</span>
            <b>{{ start() | date: 'd MMM y' }}</b></div>
          @if (finish()) { <div class="sub">Expected to finish {{ finish() | date: 'd MMM y' }}</div> }
        }
        @case ('in_progress') {
          <div class="line"><span class="tag on" data-testid="cp-phase">In progress</span>
            <span class="sub">Week {{ week().now }} of {{ week().of }}</span></div>
          <div class="bar"><i [style.width.%]="week().pct"></i></div>
          <div class="sub">Started {{ start() | date: 'd MMM y' }} · expected to finish <b data-testid="cp-finish">{{ finish() | date: 'd MMM y' }}</b></div>
        }
        @case ('finished') {
          <div class="line"><span class="tag done" data-testid="cp-phase">Course time completed</span>
            <span class="sub">{{ start() | date: 'd MMM y' }} – {{ finish() | date: 'd MMM y' }}</span></div>
        }
        @case ('completed') {
          <div class="line"><span class="tag done" data-testid="cp-phase">Completed</span>
            <span class="sub">{{ start() | date: 'd MMM y' }} – {{ finish() | date: 'd MMM y' }}</span></div>
        }
        @default {
          <div class="line"><span class="tag off" data-testid="cp-phase">Dropped</span></div>
        }
      }
      @if (att(); as a) {
        @if (ph() !== 'upcoming' && (a.present + a.absent + a.excused > 0 || ph() === 'in_progress')) {
          <div class="att" data-testid="cp-att">
            <span class="p">Present {{ a.present }}</span><span class="a">Absent {{ a.absent }}</span>
            @if (a.excused) { <span>Excused {{ a.excused }}</span> }
            @if (a.rate !== null) { <b>{{ a.rate }}%</b> }
            @if (showToday() && ph() === 'in_progress') {
              <span class="today" data-testid="cp-today">Today: {{ a.today ? a.today : (a.school_day ? (a.closed ? 'absent' : 'not yet') : 'no school') }}</span>
            }
          </div>
        }
      }
    </div>
  `,
  styles: [`
    .cp { display: grid; gap: 4px; margin-top: 6px; font-size: 13px; }
    .line { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; }
    .tag { font-size: 11.5px; font-weight: 700; padding: 2px 8px; border-radius: 99px; letter-spacing: .02em; }
    .tag.up { background: rgba(59,130,246,.14); color: #2563eb; }
    .tag.on { background: rgba(16,163,74,.14); color: #15803d; }
    .tag.done { background: rgba(107,114,128,.16); color: #4b5563; }
    .tag.off { background: rgba(220,38,38,.12); color: #b91c1c; }
    .sub { opacity: .75; font-size: 12.5px; }
    .bar { height: 6px; border-radius: 99px; background: rgba(127,127,127,.2); overflow: hidden; }
    .bar i { display: block; height: 100%; background: #16a34a; border-radius: 99px; }
    .att { display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: 12.5px; }
    .att .p { color: #15803d; font-weight: 600; } .att .a { color: #b91c1c; font-weight: 600; }
    .att .today { opacity: .75; }
    @media (prefers-color-scheme: dark) {
      .tag.up { color: #93c5fd; } .tag.on, .att .p { color: #86efac; } .tag.done { color: #d1d5db; } .tag.off, .att .a { color: #fca5a5; }
    }
  `],
})
export class CourseProgressComponent {
  start = input.required<string>();
  finish = input<string | null | undefined>(null);
  phase = input<CoursePhase | null | undefined>(null);
  status = input<string>('active');
  att = input<AttSummary | null | undefined>(null);
  showToday = input(false);

  ph = computed<CoursePhase>(() => this.phase() ?? phaseOf(this.start(), this.finish(), this.status()));
  week = computed(() => {
    const s = parse(this.start()).getTime();
    const f = this.finish() ? parse(this.finish()!).getTime() : s;
    const t = parse(kenyaToday()).getTime();
    const of = Math.max(1, Math.round((f - s + DAY) / (7 * DAY)));
    const now = Math.min(of, Math.max(1, Math.floor((t - s) / (7 * DAY)) + 1));
    const pct = Math.min(100, Math.max(2, ((t - s + DAY) / (f - s + DAY)) * 100));
    return { now, of, pct };
  });
}

/** Day-by-day attendance; staff can correct a day (present / absent / excused) with a reason. */
@Component({
  selector: 'app-attendance-list',
  imports: [DatePipe, FormsModule],
  template: `
    <div class="al" data-testid="attendance-list">
      @if (!days().length) { <p class="empty" data-testid="att-empty">No school days yet.</p> }
      @for (d of days(); track d.day) {
        <div class="row" [attr.data-day]="d.day" data-testid="att-day">
          <div class="when">{{ d.day | date: 'EEE d MMM' }}</div>
          <div class="st {{ d.status }}" data-testid="att-status">{{ label(d.status) }}</div>
          @if (canEdit()) { <button type="button" class="fix" (click)="open(d)" data-testid="att-fix">Change</button> }
          @if (d.reason) { <div class="why">{{ d.reason }}{{ d.by ? ' – ' + d.by : '' }}</div> }
          @if (editing() === d.day) {
            <div class="edit" data-testid="att-edit">
              <div class="opts">
                @for (o of opts; track o) {
                  <label><input type="radio" name="st" [value]="o" [(ngModel)]="draft.status" [attr.data-testid]="'att-opt-' + o" /> {{ label(o) }}</label>
                }
              </div>
              <input class="reason" placeholder="Reason (needed)" [(ngModel)]="draft.reason" data-testid="att-reason" />
              <div class="btns">
                <button type="button" (click)="editing.set(null)">Cancel</button>
                <button type="button" class="save" [disabled]="!draft.reason.trim()" (click)="save(d)" data-testid="att-save">Save</button>
              </div>
            </div>
          }
        </div>
      }
    </div>
  `,
  styles: [`
    .al { display: grid; gap: 2px; }
    .empty { opacity: .7; font-size: 13px; margin: 6px 0; }
    .row { display: grid; grid-template-columns: 1fr auto auto; align-items: center; gap: 4px 10px; padding: 8px 2px; border-bottom: 1px solid rgba(127,127,127,.18); font-size: 13.5px; }
    .st { font-weight: 700; font-size: 12px; padding: 2px 8px; border-radius: 99px; }
    .st.present { background: rgba(16,163,74,.14); color: #15803d; }
    .st.absent { background: rgba(220,38,38,.12); color: #b91c1c; }
    .st.excused { background: rgba(234,179,8,.18); color: #a16207; }
    .st.open { background: rgba(127,127,127,.15); }
    .fix { background: none; border: 1px solid rgba(127,127,127,.4); border-radius: 8px; padding: 3px 10px; font: inherit; font-size: 12px; color: inherit; cursor: pointer; }
    .why { grid-column: 1 / -1; font-size: 12px; opacity: .75; }
    .edit { grid-column: 1 / -1; display: grid; gap: 8px; padding: 8px; border-radius: 10px; background: rgba(127,127,127,.08); }
    .opts { display: flex; flex-wrap: wrap; gap: 12px; }
    .reason { font: inherit; padding: 8px 10px; border-radius: 8px; border: 1px solid rgba(127,127,127,.4); background: transparent; color: inherit; }
    .btns { display: flex; justify-content: flex-end; gap: 8px; }
    .btns button { font: inherit; padding: 6px 14px; border-radius: 8px; border: 1px solid rgba(127,127,127,.4); background: none; color: inherit; cursor: pointer; }
    .btns .save { background: #16a34a; border-color: #16a34a; color: #fff; }
    .btns .save:disabled { opacity: .5; }
    @media (prefers-color-scheme: dark) {
      .st.present { color: #86efac; } .st.absent { color: #fca5a5; } .st.excused { color: #fde68a; }
    }
  `],
})
export class AttendanceListComponent {
  days = input<AttDay[]>([]);
  canEdit = input(false);
  fix = output<{ day: string; status: AttDay['status']; reason: string }>();

  readonly opts: AttDay['status'][] = ['present', 'absent', 'excused'];
  editing = signal<string | null>(null);
  draft: { status: AttDay['status']; reason: string } = { status: 'present', reason: '' };

  label(s: string) {
    return s === 'open' ? 'Not yet' : s[0].toUpperCase() + s.slice(1);
  }
  open(d: AttDay) {
    this.draft = { status: d.status === 'present' ? 'excused' : 'present', reason: '' };
    this.editing.set(d.day);
  }
  save(d: AttDay) {
    this.fix.emit({ day: d.day, status: this.draft.status, reason: this.draft.reason.trim() });
    this.editing.set(null);
  }
}

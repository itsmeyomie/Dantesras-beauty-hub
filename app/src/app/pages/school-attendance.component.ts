import { DatePipe } from '@angular/common';
import { Component, computed, inject, input, OnInit, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { IonLabel, IonSegment, IonSegmentButton } from '@ionic/angular';
import { kenyaToday } from '../core/course-progress.component';
import { DataService } from '../core/data.service';
import { excelCsv, pdfReport, saveFile } from '../core/export';
import { AttDay, AttDayRow, AttDaySheet, AttSumRow, CoursePhase, Student } from '../core/models';
import { Ui } from '../core/ui';

type View = 'today' | 'summary' | 'lists';
type Period = 'week' | 'month' | 'course';

const LOW_RATE = 75;   // below this: needs attention
const RUN = 3;         // absent this many school days in a row: needs attention

const LABEL: Record<string, string> = { present: 'Present', absent: 'Absent', excused: 'Excused', open: 'Not yet' };
const addDays = (d: string, n: number) => {
  const x = new Date(d + 'T00:00:00Z');
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};

/** School → Attendance: one day, a period summary, and who is starting / studying / finished / dropped out. */
@Component({
  selector: 'app-school-attendance',
  imports: [DatePipe, FormsModule, IonSegment, IonSegmentButton, IonLabel],
  template: `
    <div class="att-mod" data-testid="att-module">
      <ion-segment [value]="view()" (ionChange)="setView($any($event.detail.value))" class="sub">
        <ion-segment-button value="today" data-testid="att-view-today"><ion-label>Day</ion-label></ion-segment-button>
        <ion-segment-button value="summary" data-testid="att-view-summary"><ion-label>Summary</ion-label></ion-segment-button>
        <ion-segment-button value="lists" data-testid="att-view-lists"><ion-label>Students</ion-label></ion-segment-button>
      </ion-segment>

      @if (view() === 'today') {
        <div class="bar">
          <button class="nav" (click)="moveDay(-1)" aria-label="Day before">‹</button>
          <input type="date" [max]="today()" [ngModel]="day()" (ngModelChange)="pickDay($event)" data-testid="att-date" />
          <button class="nav" (click)="moveDay(1)" [disabled]="day() >= today()" aria-label="Next day">›</button>
          @if (day() !== today()) { <button class="link" (click)="pickDay(today())">Today</button> }
        </div>
        @if (sheet(); as s) {
          <span hidden data-testid="att-sheet-day" [attr.data-day]="s.day"></span>
          @if (!s.school_day && !s.students.length) {
            <div class="card empty" data-testid="att-no-school">No school on Saturday or Sunday.</div>
          } @else {
            <div class="counts" [class.three]="s.closed">
              <div class="cbox ok"><b data-testid="att-count-present">{{ count('present') }}</b><span>Present</span></div>
              <div class="cbox bad"><b data-testid="att-count-absent">{{ count('absent') }}</b><span>Absent</span></div>
              <div class="cbox warn"><b data-testid="att-count-excused">{{ count('excused') }}</b><span>Excused</span></div>
              @if (!s.closed) { <div class="cbox"><b data-testid="att-count-open">{{ count('open') }}</b><span>Not yet</span></div> }
            </div>
            @if (!s.closed) { <p class="muted small note">"Not yet" becomes Absent at 7 pm.</p> }
            <div class="card">
              @for (r of s.students; track r.id) {
                <div class="drow" [attr.data-id]="r.id" data-testid="att-row">
                  <div class="who"><strong>{{ r.name }}</strong><div class="muted small">{{ r.course }}{{ r.teacher ? ' · ' + r.teacher : '' }}</div>
                    @if (r.reason) { <div class="muted small">{{ r.reason }}{{ r.by ? ' – ' + r.by : '' }}</div> }
                  </div>
                  <div class="right">
                    <span class="st {{ r.status }}" data-testid="att-row-status">{{ label(r.status) }}</span>
                    @if (r.status === 'present' && r.at && !r.by) { <div class="muted small">{{ r.at | date: 'HH:mm' }}</div> }
                    <button class="link" (click)="edit(r)" data-testid="att-row-fix">Change</button>
                  </div>
                  @if (editing() === r.id) {
                    <div class="edit" data-testid="att-row-edit">
                      <div class="opts">
                        @for (o of opts; track o) {
                          <label><input type="radio" [name]="'st-' + r.id" [value]="o" [(ngModel)]="draft.status" [attr.data-testid]="'att-row-opt-' + o" /> {{ label(o) }}</label>
                        }
                      </div>
                      <input class="reason" placeholder="Reason (needed)" [(ngModel)]="draft.reason" data-testid="att-row-reason" />
                      <div class="btns">
                        <button (click)="editing.set(null)">Cancel</button>
                        <button class="save" [disabled]="!draft.reason.trim() || busy()" (click)="save(r)" data-testid="att-row-save">Save</button>
                      </div>
                    </div>
                  }
                </div>
              } @empty { <div class="empty" data-testid="att-day-empty">No courses running on this day.</div> }
            </div>
          }
        } @else { <div class="card empty">Loading…</div> }
      }

      @if (view() === 'summary') {
        <div class="bar wrap">
          <select [ngModel]="period()" (ngModelChange)="setPeriod($event)" data-testid="att-period">
            <option value="week">This week</option><option value="month">This month</option><option value="course">Whole course</option>
          </select>
          <select [(ngModel)]="courseId" data-testid="att-course">
            <option value="">All courses</option>
            @for (c of courses(); track c.id) { <option [value]="c.id">{{ c.name }}</option> }
          </select>
          <select [(ngModel)]="teacherId" data-testid="att-teacher">
            <option value="">All teachers</option>
            @for (t of teacherList(); track t.id) { <option [value]="t.id">{{ t.name }}</option> }
          </select>
          <label class="chk"><input type="checkbox" [(ngModel)]="onlyAttention" data-testid="att-only-red" /> Needs attention only</label>
          <span class="spacer"></span>
          <button class="btn" (click)="exportPdf()" data-testid="att-pdf">PDF / print</button>
          <button class="btn" (click)="exportExcel()">Excel</button>
        </div>
        <p class="muted small">{{ periodText() }}. Red = below {{ low }}% or absent {{ run }} school days in a row.</p>
        @if (rows(); as all) {
          @if (attentionCount()) {
            <div class="card alert" data-testid="att-attention">{{ attentionCount() }} student{{ attentionCount() === 1 ? ' needs' : 's need' }} attention</div>
          }
          <div class="card">
            @for (r of shown(); track r.id) {
              <div class="srow" [class.red]="attention(r)" [attr.data-id]="r.id" data-testid="att-sum-row" (click)="open(r.id)">
                <div class="who"><strong>{{ r.name }}</strong><div class="muted small">{{ r.course }}{{ r.teacher ? ' · ' + r.teacher : '' }}{{ r.status === 'dropped' ? ' · dropped out' : r.status === 'completed' ? ' · completed' : '' }}</div>
                  @if (attention(r)) { <div class="why small" data-testid="att-why">{{ why(r) }}</div> }</div>
                <div class="rate" data-testid="att-sum-rate">{{ r.rate === null ? '–' : r.rate + '%' }}</div>
                <div class="nums"><span class="p">Present {{ r.present }}</span><span class="a">Absent {{ r.absent }}</span><span class="e">Excused {{ r.excused }}</span></div>
              </div>
            } @empty { <div class="empty">No school days in this period.</div> }
          </div>
        } @else { <div class="card empty">Loading…</div> }
      }

      @if (view() === 'lists') {
        @for (g of groups(); track g.key) {
          <div class="section-title" [attr.data-group]="g.key" data-testid="att-group">{{ g.title }} ({{ g.list.length }})</div>
          <div class="card">
            @for (s of g.list; track s.id) {
              <div class="lrow" (click)="open(s.id)" data-testid="att-list-row" [attr.data-group]="g.key">
                <div><strong>{{ s.name }}</strong><div class="muted small">{{ s.course_name }}{{ s.teacher_name ? ' · ' + s.teacher_name : '' }}</div></div>
                <div class="right small">
                  @switch (g.key) {
                    @case ('upcoming') { Starts {{ s.start_date | date: 'd MMM y' }} }
                    @case ('in_progress') { Finishes {{ s.finish_date | date: 'd MMM y' }}
                      @if (s.attendance?.rate !== null && s.attendance?.rate !== undefined) { · {{ s.attendance!.rate }}% } }
                    @case ('finished') { Ended {{ s.finish_date | date: 'd MMM y' }} – mark Completed }
                    @case ('completed') { Completed {{ (s.ended_at || s.finish_date) | date: 'd MMM y' }} }
                    @case ('dropped') { <span data-testid="att-dropped-when">Left {{ s.ended_at | date: 'd MMM y' }}</span> }
                  }
                  @if (g.key === 'dropped' && s.end_reason) { <div class="muted" data-testid="att-dropped-why">{{ s.end_reason }}</div> }
                </div>
              </div>
            } @empty { <div class="empty">None.</div> }
          </div>
        }
      }
    </div>
  `,
  styles: `
    .sub { margin: 12px 0 10px; max-width: 420px; }
    .bar { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
    .bar.wrap { flex-wrap: wrap; }
    .bar input[type=date], .bar select { font: inherit; padding: 7px 10px; border-radius: 9px; border: 1px solid var(--app-border); background: var(--app-card-bg); color: inherit; }
    .nav { font: inherit; font-size: 1.2rem; width: 36px; height: 36px; border-radius: 9px; border: 1px solid var(--app-border); background: var(--app-card-bg); color: inherit; cursor: pointer; }
    .nav:disabled { opacity: .4; }
    .link { background: none; border: 0; color: var(--app-maroon); font: inherit; font-weight: 600; cursor: pointer; padding: 4px 0; font-size: .85rem; }
    .btn { font: inherit; font-size: .85rem; padding: 7px 12px; border-radius: 9px; border: 1px solid var(--app-border); background: var(--app-card-bg); color: inherit; cursor: pointer; }
    .chk { display: flex; align-items: center; gap: 6px; font-size: .85rem; }
    .spacer { flex: 1; }
    .counts { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 6px; }
    .counts.three { grid-template-columns: repeat(3, 1fr); }
    .cbox { background: var(--app-card-bg); border: 1px solid var(--app-border); border-radius: 12px; padding: 8px 6px; text-align: center; display: grid; gap: 2px; min-width: 0; }
    .cbox b { font-size: 1.35rem; font-variant-numeric: tabular-nums; line-height: 1.2; }
    .cbox span { font-size: .72rem; text-transform: uppercase; letter-spacing: .03em; color: var(--app-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .cbox.ok b { color: #15803d; } .cbox.bad b { color: #b91c1c; } .cbox.warn b { color: #a16207; }
    .note { margin: 0 0 10px; }
    .who { display: grid; gap: 2px; min-width: 0; align-content: start; }
    .who > .muted, .lrow strong + .muted { margin-left: 0; }
    .who strong { overflow-wrap: anywhere; }
    .srow { display: grid; grid-template-columns: 1fr auto; gap: 4px 10px; padding: 10px 8px; margin: 0 -8px; border-bottom: 1px solid var(--app-border); cursor: pointer; border-radius: 8px; }
    .srow:last-child { border-bottom: 0; }
    .srow.red { background: rgba(220,38,38,.06); box-shadow: inset 3px 0 0 #dc2626; }
    .rate { font-weight: 700; font-size: 1.1rem; font-variant-numeric: tabular-nums; align-self: start; }
    .nums { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: .82rem; }
    .nums .p { color: #15803d; } .nums .a { color: #b91c1c; } .nums .e { color: #a16207; }
    .bar.wrap select { flex: 1 1 140px; min-width: 0; }
    .bar.wrap .spacer { flex-basis: 100%; height: 0; }
    @media (min-width: 900px) { .bar.wrap .spacer { flex: 1; flex-basis: auto; } .bar.wrap select { flex: 0 1 auto; } }
    .drow { display: grid; grid-template-columns: 1fr auto; gap: 6px 10px; padding: 10px 0; border-bottom: 1px solid var(--app-border); }
    .drow:last-child, .lrow:last-child { border-bottom: 0; }
    .right { text-align: right; display: grid; justify-items: end; gap: 2px; }
    .st { font-weight: 700; font-size: 12px; padding: 2px 9px; border-radius: 99px; }
    .st.present { background: rgba(16,163,74,.14); color: #15803d; }
    .st.absent { background: rgba(220,38,38,.12); color: #b91c1c; }
    .st.excused { background: rgba(234,179,8,.18); color: #a16207; }
    .st.open { background: rgba(127,127,127,.15); }
    .edit { grid-column: 1 / -1; display: grid; gap: 8px; padding: 10px; border-radius: 10px; background: rgba(127,127,127,.08); }
    .opts { display: flex; flex-wrap: wrap; gap: 14px; }
    .reason { font: inherit; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--app-border); background: transparent; color: inherit; }
    .btns { display: flex; justify-content: flex-end; gap: 8px; }
    .btns button { font: inherit; padding: 6px 14px; border-radius: 8px; border: 1px solid var(--app-border); background: none; color: inherit; cursor: pointer; }
    .btns .save { background: #16a34a; border-color: #16a34a; color: #fff; }
    .btns .save:disabled { opacity: .5; }
    .alert { border-color: #fca5a5; background: rgba(220,38,38,.07); color: #b91c1c; font-weight: 600; margin-bottom: 10px; }
    .why { color: #b91c1c; font-weight: 600; margin-top: 2px; }
    .lrow { display: grid; gap: 2px; padding: 10px 0; border-bottom: 1px solid var(--app-border); cursor: pointer; }
    .lrow > div:first-child { min-width: 0; overflow-wrap: anywhere; }
    .lrow .right { text-align: left; justify-items: start; color: var(--app-muted); }
    @media (min-width: 700px) {
      .lrow { grid-template-columns: 1fr auto; gap: 10px; }
      .lrow .right { text-align: right; justify-items: end; color: inherit; }
    }
    .empty { color: var(--app-muted); padding: 8px 0; }
    @media (prefers-color-scheme: dark) {
      .cbox.ok b, .st.present, .nums .p { color: #86efac; } .cbox.bad b, .st.absent, .why, .alert, .nums .a { color: #fca5a5; } .cbox.warn b, .st.excused, .nums .e { color: #fde68a; }
    }
  `,
})
export class SchoolAttendanceComponent implements OnInit {
  private data = inject(DataService);
  private ui = inject(Ui);
  students = input<Student[]>([]);
  teachers = input<{ id: string; name: string }[]>([]);
  /** open the student's page (fees, attendance history, edit) */
  openStudent = output<string>();
  /** something changed: the students list should reload */
  changed = output<void>();

  readonly low = LOW_RATE;
  readonly run = RUN;
  readonly opts: AttDay['status'][] = ['present', 'absent', 'excused'];
  readonly view = signal<View>('today');
  readonly today = signal(kenyaToday());
  readonly day = signal(kenyaToday());
  readonly sheet = signal<AttDaySheet | null>(null);
  readonly period = signal<Period>('week');
  readonly rows = signal<AttSumRow[] | null>(null);
  readonly editing = signal<string | null>(null);
  readonly busy = signal(false);
  draft: { status: AttDay['status']; reason: string } = { status: 'present', reason: '' };
  courseId = '';
  teacherId = '';
  onlyAttention = false;

  readonly courses = computed(() => this.data.courses());
  readonly teacherList = computed(() => {
    const m = new Map<string, string>();
    for (const t of this.teachers()) m.set(t.id, t.name);
    for (const r of this.rows() ?? []) if (r.teacher_id && r.teacher) m.set(r.teacher_id, r.teacher);
    return [...m].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  });
  readonly attentionCount = computed(() => (this.rows() ?? []).filter((r) => r.status === 'active' && this.attention(r)).length);
  readonly groups = computed(() => {
    const by = (k: CoursePhase) => this.students().filter((s) => (s.phase ?? (s.status === 'active' ? 'in_progress' : s.status)) === k);
    return [
      { key: 'in_progress', title: 'In progress', list: by('in_progress') },
      { key: 'upcoming', title: 'Expected to start', list: by('upcoming') },
      { key: 'finished', title: 'Course time finished – not yet marked', list: by('finished') },
      { key: 'completed', title: 'Completed', list: by('completed') },
      { key: 'dropped', title: 'Dropped out', list: by('dropped') },
    ];
  });

  ngOnInit() {
    void this.loadDay();
  }
  /** rows after the course / teacher / red filters (a getter: the filters are plain fields) */
  shown(): AttSumRow[] {
    return (this.rows() ?? []).filter((r) => (!this.courseId || r.course_id === this.courseId)
      && (!this.teacherId || r.teacher_id === this.teacherId) && (!this.onlyAttention || this.attention(r)));
  }
  attention(r: AttSumRow) {
    return (r.rate !== null && r.rate < LOW_RATE) || r.absent_run >= RUN;
  }
  why(r: AttSumRow) {
    const parts: string[] = [];
    if (r.absent_run >= RUN) parts.push(`absent ${r.absent_run} days in a row`);
    if (r.rate !== null && r.rate < LOW_RATE) parts.push(`${r.rate}% attendance`);
    return parts.join(' · ');
  }
  label(s: string) {
    return LABEL[s] ?? s;
  }
  count(s: AttDay['status']) {
    return (this.sheet()?.students ?? []).filter((r) => r.status === s).length;
  }

  setView(v: View) {
    this.view.set(v);
    if (v === 'today') void this.loadDay();
    if (v === 'summary') void this.loadSummary();
  }
  pickDay(d: string) {
    if (!d) return;
    this.day.set(d > this.today() ? this.today() : d);
    void this.loadDay();
  }
  moveDay(n: number) {
    this.pickDay(addDays(this.day(), n));
  }
  async loadDay() {
    this.today.set(kenyaToday());
    this.editing.set(null);
    try {
      const s = await this.data.schoolAttendanceDay(this.day());
      this.sheet.set(s);
      this.today.set(String(s.today).slice(0, 10));
    } catch (e) {
      this.ui.error(e);
    }
  }
  setPeriod(p: Period) {
    this.period.set(p);
    void this.loadSummary();
  }
  private range(): [string | null, string] {
    const t = this.today();
    if (this.period() === 'course') return [null, t];
    if (this.period() === 'month') return [t.slice(0, 8) + '01', t];
    const dow = (new Date(t + 'T00:00:00Z').getUTCDay() + 6) % 7; // Monday = 0
    return [addDays(t, -dow), t];
  }
  periodText() {
    const [f, t] = this.range();
    const fmt = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('en-KE', { day: 'numeric', month: 'short' });
    return f ? `${fmt(f)} – ${fmt(t)}` : `Whole course, up to ${fmt(t)}`;
  }
  async loadSummary() {
    this.rows.set(null);
    try {
      const [f, t] = this.range();
      this.rows.set(await this.data.schoolAttendanceSummary(f, t));
    } catch (e) {
      this.ui.error(e);
      this.rows.set([]);
    }
  }

  edit(r: AttDayRow) {
    this.draft = { status: r.status === 'present' ? 'excused' : 'present', reason: '' };
    this.editing.set(r.id);
  }
  async save(r: AttDayRow) {
    this.busy.set(true);
    try {
      await this.data.setSchoolAttendance(r.id, this.day(), this.draft.status, this.draft.reason.trim());
      this.ui.toast('Attendance updated', 'success');
      await this.loadDay();
      this.changed.emit();
    } catch (e) {
      this.ui.error(e);
    } finally {
      this.busy.set(false);
    }
  }
  open(id: string) {
    this.openStudent.emit(id);
  }

  private tableRows() {
    return this.shown().map((r) => [r.name, r.course, r.teacher ?? '', r.present, r.absent, r.excused,
      r.rate === null ? '' : r.rate + '%', this.attention(r) ? this.why(r) : (r.status === 'active' ? '' : r.status)]);
  }
  private tables() {
    return [{ heading: `Attendance – ${this.periodText()}`, head: ['Student', 'Course', 'Teacher', 'Present', 'Absent', 'Excused', 'Rate', 'Note'], body: this.tableRows() }];
  }
  async exportPdf() {
    try {
      const sub = `Dantesras Hair and Beauty School · printed ${new Date().toLocaleString('en-KE')}`;
      await saveFile(`attendance-${this.today()}.pdf`, await pdfReport('School attendance', sub, this.tables()));
    } catch (e) {
      this.ui.error(e);
    }
  }
  async exportExcel() {
    try {
      await saveFile(`attendance-${this.today()}.csv`, excelCsv('School attendance', this.tables()));
    } catch (e) {
      this.ui.error(e);
    }
  }
}

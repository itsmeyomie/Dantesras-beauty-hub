import { Booking, Staff, StaffAway, StaffOff, StaffRoleDef } from './models';

/** Who is free and who is occupied – for the owner, manager and front desk when giving out work. */
export type TeamState = 'chair' | 'busy' | 'free' | 'off' | 'away';
export interface TeamMember {
  staff: Staff;
  state: TeamState;
  /** the booking that makes them busy (now, or at the time being checked) */
  with: Booking | null;
  /** their next booking later on */
  next: Booking | null;
  /** today's work, in time order */
  day: Booking[];
  label: string;
  /** finishes other stylists' work (and is not a main stylist) */
  finisher: boolean;
}

const HOLDS = ['requested', 'pending', 'booked', 'waiting', 'in_progress'];
const hhmm = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
export const clientName = (b: Booking) => b.clients?.name ?? b.guest_name ?? 'Client';

const has = (s: Staff, roles: StaffRoleDef[], flag: 'serves' | 'finishes') =>
  roles.length ? roles.some((r) => r[flag] && s.roles.includes(r.key)) : flag === 'serves' && s.roles.includes('stylist');
/** Everyone active who works on clients: main stylists and finishers. */
export function serving(staff: Staff[], roles: StaffRoleDef[] = []): Staff[] {
  return staff.filter((s) => s.active && (has(s, roles, 'serves') || has(s, roles, 'finishes')));
}
/** Can be the main stylist on a booking. */
export const isMain = (s: Staff, roles: StaffRoleDef[]) => has(s, roles, 'serves');
/** Finishes the main stylist's work. */
export const isFinisher = (s: Staff, roles: StaffRoleDef[]) => has(s, roles, 'finishes');

/** Start and end (ms) of a booking; a client in the chair keeps the stylist busy until checkout.
 *  Returns null for a long-forgotten "in progress" booking (past its expected end plus a grace
 *  period, never checked out) – it no longer occupies anyone, it's just stuck data. */
export function span(b: Booking, now = Date.now(), graceMin = 20): [number, number] | null {
  const from = b.status === 'in_progress' ? (b.started_at ?? b.scheduled_at) : b.status === 'waiting' ? null : b.scheduled_at;
  if (!from) return null;
  const s = new Date(from).getTime();
  let e = s + (b.duration_min ?? 60) * 60000;
  if (b.status === 'in_progress') {
    if (now > e + graceMin * 60000) return null;
    e = Math.max(e, now + 5 * 60000);
  }
  return [s, e];
}
/** Still genuinely "in the chair" right now (not a forgotten checkout). */
export const inChairNow = (b: Booking, now = Date.now()) => b.status === 'in_progress' && !!span(b, now);
/** "In progress" long past its expected end – someone forgot to check this client out. */
export const chairForgotten = (b: Booking, now = Date.now()) => b.status === 'in_progress' && !span(b, now);

function mine(bookings: Booking[], id: string) {
  return bookings.filter((b) => HOLDS.includes(b.status) && (b.booking_staff ?? []).some((x) => x.staff_id === id));
}
const sortByTime = (list: Booking[]) =>
  [...list].sort((a, b) => (span(a)?.[0] ?? 0) - (span(b)?.[0] ?? 0));
const ORDER: Record<TeamState, number> = { free: 0, busy: 1, chair: 2, away: 3, off: 4 };
/** the Away window that covers [from, to) for this person, if any */
export function awayAt(aways: StaffAway[], staffId: string, from: number, to: number): StaffAway | null {
  return aways.find((a) => a.staff_id === staffId && new Date(a.starts_at).getTime() < to && new Date(a.ends_at).getTime() > from) ?? null;
}
const awayLabel = (a: StaffAway, now: number) =>
  a.emergency ? 'Left for the day' : (new Date(a.starts_at).getTime() > now ? `Away ${hhmm(new Date(a.starts_at).getTime())}–${hhmm(new Date(a.ends_at).getTime())}` : `Away until ${hhmm(new Date(a.ends_at).getTime())}`);
/** Kenya date (YYYY-MM-DD) of a moment */
export const nairobiDay = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });
/** the days-off entry that covers this person on this date, if any */
export function offOn(offs: StaffOff[], staffId: string, day: string): StaffOff | null {
  return offs.find((o) => o.staff_id === staffId && day >= o.from_date && day <= o.to_date) ?? null;
}
const dayLabel = (iso: string) => new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
/** "Off today", "Off until 5 Dec" */
export const offLabel = (o: StaffOff, day: string) => (o.to_date <= day ? 'Off today' : 'Off until ' + dayLabel(o.to_date));

/** The team right now: in the chair, booked at this moment, or free (with their next client). */
export function teamNow(staff: Staff[], bookings: Booking[], now = Date.now(), roles: StaffRoleDef[] = [], offs: StaffOff[] = [], aways: StaffAway[] = []): TeamMember[] {
  const today = nairobiDay(now);
  return serving(staff, roles).map((s) => {
    const off = offOn(offs, s.id, today);
    if (off) return { staff: s, state: 'off' as TeamState, with: null, next: null, day: sortByTime(mine(bookings, s.id)), label: offLabel(off, today), finisher: isFinisher(s, roles) && !isMain(s, roles) };
    const away = awayAt(aways, s.id, now, now + 1);
    if (away) return { staff: s, state: 'away' as TeamState, with: null, next: null, day: sortByTime(mine(bookings, s.id)), label: awayLabel(away, now), finisher: isFinisher(s, roles) && !isMain(s, roles) };
    const list = sortByTime(mine(bookings, s.id));
    const chair = list.find((b) => inChairNow(b, now)) ?? null;
    const busy = chair ?? list.find((b) => { const t = span(b, now); return !!t && t[0] <= now && t[1] > now; }) ?? null;
    const next = list.find((b) => b !== busy && (span(b, now)?.[0] ?? 0) > now) ?? null;
    const state: TeamState = chair ? 'chair' : busy ? 'busy' : 'free';
    const until = busy ? span(busy, now)?.[1] : null;
    const label = chair ? `With ${clientName(chair).split(' ')[0]}${until ? ' till ' + hhmm(until) : ''}`
      : busy ? `Booked till ${hhmm(until!)}`
      : next ? `Free · next ${hhmm(span(next, now)![0])}` : 'Free';
    return { staff: s, state, with: busy, next, day: list, label, finisher: isFinisher(s, roles) && !isMain(s, roles) };
  }).sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.staff.name.localeCompare(b.staff.name));
}

/** The team at a given time slot: who is free for [start, start + minutes). */
export function teamAt(staff: Staff[], bookings: Booking[], start: number, minutes: number, ignoreId?: string, now = Date.now(), roles: StaffRoleDef[] = [], offs: StaffOff[] = [], aways: StaffAway[] = []): TeamMember[] {
  const end = start + minutes * 60000;
  const day = nairobiDay(start);
  return serving(staff, roles).map((s) => {
    const off = offOn(offs, s.id, day);
    if (off) return { staff: s, state: 'off' as TeamState, with: null, next: null, day: sortByTime(mine(bookings, s.id).filter((b) => b.id !== ignoreId)), label: offLabel(off, day), finisher: isFinisher(s, roles) && !isMain(s, roles) };
    const away = awayAt(aways, s.id, start, end);
    if (away) return { staff: s, state: 'away' as TeamState, with: null, next: null, day: sortByTime(mine(bookings, s.id).filter((b) => b.id !== ignoreId)), label: awayLabel(away, now), finisher: isFinisher(s, roles) && !isMain(s, roles) };
    const list = sortByTime(mine(bookings, s.id).filter((b) => b.id !== ignoreId));
    const clash = list.find((b) => { const t = span(b, now); return !!t && t[0] < end && t[1] > start; }) ?? null;
    const state: TeamState = !clash ? 'free' : clash.status === 'in_progress' ? 'chair' : 'busy';
    let label = 'Free then';
    if (clash) {
      const t = span(clash, now)!;
      label = clash.status === 'in_progress' ? `In chair with ${clientName(clash).split(' ')[0]} till ${hhmm(t[1])}`
        : `Busy: ${clientName(clash).split(' ')[0]} ${hhmm(t[0])}–${hhmm(t[1])}`;
    }
    return { staff: s, state, with: clash, next: null, day: list, label, finisher: isFinisher(s, roles) && !isMain(s, roles) };
  }).sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.staff.name.localeCompare(b.staff.name));
}

/** "Esther & Mercy + finisher Faith" – who works on a booking. */
export function crewNames(b: Booking, firstOnly = false): string {
  const n = (s: { staff?: { name: string } }) => (firstOnly ? s.staff?.name?.split(' ')[0] : s.staff?.name);
  const st = b.booking_staff ?? [];
  const main = st.filter((s) => s.part !== 'finisher').map(n).filter(Boolean).join(' & ');
  const fin = st.filter((s) => s.part === 'finisher').map(n).filter(Boolean).join(' & ');
  return [main, fin ? 'finisher ' + fin : ''].filter(Boolean).join(' + ');
}
/** Main stylist ids only (not the finisher). */
export const mainIds = (b: Booking) => (b.booking_staff ?? []).filter((s) => s.part !== 'finisher').map((s) => s.staff_id);

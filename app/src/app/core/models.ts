export type Channel = 'salon' | 'home' | 'walkin';
export type BookingStatus = 'requested' | 'pending' | 'booked' | 'waiting' | 'in_progress' | 'completed' | 'cancelled' | 'no_show' | 'declined';
export type PayMethod = 'cash' | 'mpesa_till' | 'mpesa_paybill' | 'mpesa_send';

export const PAY_METHODS: { value: PayMethod; label: string }[] = [
  { value: 'cash', label: 'Cash' },
  { value: 'mpesa_till', label: 'M-Pesa Till' },
  { value: 'mpesa_paybill', label: 'M-Pesa Paybill' },
  { value: 'mpesa_send', label: 'M-Pesa Send Money' },
];
export const CHANNELS: { value: Channel; label: string }[] = [
  { value: 'salon', label: 'Salon booking' },
  { value: 'home', label: 'Home service' },
  { value: 'walkin', label: 'Walk-in' },
];
export const SOURCES = ['Call', 'WhatsApp', 'Instagram', 'Facebook', 'TikTok', 'In person', 'Referral'];

export interface Staff {
  id: string; name: string; phone: string | null; roles: string[];
  basic_salary: number; payout_schedule: 'daily' | 'weekly' | 'biweekly' | 'monthly'; active: boolean;
  photo?: string | null; specialty?: string | null;
  left_at?: string | null; left_reason?: string | null;
}
/** Days a staff member is off (inclusive dates, YYYY-MM-DD). */
export interface StaffOff { id: string; staff_id: string; from_date: string; to_date: string; note: string | null; }
/** A few hours away (or an emergency): a time window. */
export interface StaffAway { id: string; staff_id: string; starts_at: string; ends_at: string; note: string | null; emergency: boolean; }
/** A job / role. The owner creates them and picks the screens each one can open. */
export interface StaffRoleDef {
  key: string; name: string; areas: string[]; serves: boolean; finishes: boolean; built_in: boolean; sort: number;
}
export interface Client {
  id: string; name: string; phone: string | null; whatsapp: string | null; birth_date: string | null;
  gender: string | null; area: string | null; source: string | null; notes: string | null;
  parent_id: string | null; preferred_staff_id: string | null; created_at: string;
}
/** staff_only: hidden from clients (menu, online booking), e.g. Finishers */
export interface Category { id: string; name: string; client_type: 'kids' | 'adult' | 'any'; sort: number; staff_only?: boolean; }
export interface Variant { id: string; service_id: string; name: string; price: number; sort: number; }
export interface Service {
  id: string; category_id: string; name: string; price: number; price_type: 'fixed' | 'range' | 'from';
  max_price: number | null; commission_pct: number; active: boolean; sort: number;
  /** fee-split pay rule: blank = the default from Settings */
  /** staff pay (owner only): salon fee, finisher amount, main-stylist amount (KSh) or % of the rest */
  salon_fee?: number | null; finisher_fee?: number | null; stylist_pct?: number | null; stylist_fee?: number | null;
  service_variants?: Variant[];
}
export interface Product {
  id: string; name: string; category: string | null; unit: string; price: number; cost: number;
  stock_qty: number; low_stock: number; commission_pct: number; status: 'active' | 'pending' | 'inactive';
  /** staff get this many KSh per item sold (shared by everyone on the job) */
  staff_fee?: number | null;
}
export interface BookingService { id?: string; service_id: string | null; variant_id: string | null; name: string; price: number; }
/** Hair the salon carries to a home service (a product from stock). */
export interface HairItem { product_id: string; name: string; qty: number; price: number; }
/** Something bought from an outside shop (e.g. braids we don't have); the shop is paid later (in the evening). */
export interface OutsideBuy {
  id: string; bought_at: string; shop: string; item: string; qty: number; cost: number;
  booking_id: string | null; on_bill: boolean; bill_price: number | null; sale_id: string | null; notes: string | null;
  recorded_by: string | null; paid_at: string | null; paid_method: 'cash' | 'mpesa' | null; paid_ref: string | null; paid_by: string | null;
  bookings?: { guest_name: string | null; status: string; clients: { name: string } | null } | null;
}
export interface Booking {
  id: string; client_id: string | null; guest_name: string | null; channel: Channel; source: string | null;
  status: BookingStatus; scheduled_at: string | null; duration_min: number | null; address: string | null;
  stylists_needed: number; transport_fee: number; notes: string | null; created_at: string;
  started_at: string | null; completed_at: string | null; cancel_reason: string | null;
  online?: boolean; response_note?: string | null;
  /** client served before the booked day: why, and the day they had booked */
  early_reason?: string | null; original_scheduled_at?: string | null;
  /** home service: the salon brings the hair (hair_items go on her bill) or the client has it */
  hair_source?: 'salon' | 'client' | null; hair_items?: HairItem[];
  /** phone: only for the owner (see DataService.contacts) */
  clients?: { name: string; phone?: string | null } | null;
  booking_services?: BookingService[];
  booking_staff?: { staff_id: string; part?: 'main' | 'finisher'; staff?: { name: string } }[];
  payments?: { amount: number; kind: string }[];
}
export interface Course {
  id: string; name: string; fee: number; fee_type: 'total' | 'monthly';
  duration_value: number; duration_unit: 'weeks' | 'months'; active: boolean;
  /** one month's fee to hold a place; empty = worked out from the fee */
  booking_fee?: number | null;
}
export interface Student {
  id: string; name: string; phone: string | null; guardian_name: string | null; guardian_phone: string | null;
  course_id: string; course_name?: string; start_date: string; status: 'active' | 'completed' | 'dropped';
  total_fee: number; paid?: number; balance?: number; notes: string | null;
  teacher_id?: string | null; teacher_name?: string | null; discount?: number; booking_credit?: number;
  finish_date?: string | null; phase?: CoursePhase; attendance?: AttSummary | null; attendance_from?: string | null;
  ended_at?: string | null; end_reason?: string | null;
  terms_version?: string | null; terms_accepted_at?: string | null; terms_accepted_by?: string | null;
}
/** where a student is in the course: worked out from the start date and the course length */
export type CoursePhase = 'upcoming' | 'in_progress' | 'finished' | 'completed' | 'dropped';
export interface AttSummary {
  present: number; absent: number; excused: number; rate: number | null;
  today: 'present' | 'absent' | 'excused' | null; school_day: boolean; closed: boolean; can_mark: boolean;
}
export interface AttDay { day: string; status: 'present' | 'absent' | 'excused' | 'open'; reason: string | null; by: string | null; at: string | null; }
/** School → Attendance: one day */
export interface AttDayRow { id: string; name: string; phone: string | null; course: string; teacher: string | null; teacher_id: string | null;
  status: AttDay['status']; at: string | null; reason: string | null; by: string | null; }
export interface AttDaySheet { day: string; school_day: boolean; today: string; closed: boolean; students: AttDayRow[]; }
/** School → Attendance: one student over a period */
export interface AttSumRow { id: string; name: string; course: string; course_id: string; teacher: string | null; teacher_id: string | null;
  status: string; phase: CoursePhase; start_date: string; finish_date: string; ended_at: string | null; end_reason: string | null;
  present: number; absent: number; excused: number; rate: number | null; absent_run: number; }
export interface Attendance { summary: AttSummary | null; days: AttDay[]; }
export interface SchoolBookingItem {
  id: string; course_id: string; course: string; booking_fee: number; course_total: number;
  student_id: string | null; discount: number | null; total_fee: number | null; teacher: string | null;
  offer_name?: string | null; offer_pct?: number | null;
}
export interface SchoolBooking {
  id: string; booking_no: string; status: 'awaiting_fee' | 'held' | 'accepted' | 'declined' | 'cancelled'; name: string;
  phone?: string | null; email?: string | null; guardian_name: string | null; guardian_phone?: string | null;
  preferred_start: string | null; notes: string | null; response_note: string | null;
  fee_total: number; credit_used: number; paid: number; due: number;
  created_at: string; held_at: string | null; answered_at: string | null;
  terms_version?: string | null; terms_accepted_at?: string | null;
  items: SchoolBookingItem[];
}
export interface Debt {
  sale_id: string; sold_at: string; total: number; paid: number; balance: number;
  client_id: string; client_name: string; client_phone: string | null; days_owed: number;
}
export interface StaffBalance {
  staff_id: string; name: string; active: boolean; payout_schedule: string; basic_salary: number;
  commission_total: number; transport_total: number; paid_out: number; unpaid: number;
  adjustments_total?: number; earned_total?: number;
  left_at?: string | null; left_reason?: string | null;
}
export interface PaymentInput { method: PayMethod; amount: number | null; mpesa_ref?: string; mpesa_time?: string; }

export interface Report {
  from: string; to: string; sales_total: number; sales_count: number; clients_served: number; avg_ticket: number;
  services_total: number; products_total: number; discounts: number; transport_fees: number; debt_created: number;
  commission: number; product_cost: number; voids: number;
  collected: { salon: number; school: number };
  by_method: Record<string, number>; school_by_method: Record<string, number>;
  by_channel: { channel: Channel; count: number; total: number }[];
  top_services: { name: string; count: number; total: number }[];
  top_products: { name: string; count: number; total: number }[];
  by_category: { name: string; total: number }[];
  by_staff: { id: string; name: string; clients: number; sales: number; commission: number }[];
  by_source: { source: string; count: number; total: number }[];
  by_hour: { hour: number; count: number; total: number }[];
  by_weekday: { dow: number; count: number; total: number }[];
  daily: { day: string; count: number; total: number }[];
  no_shows: number; forfeited_deposits: number; debts_outstanding: number; school_balances: number;
}

export function methodLabel(m: string): string {
  return PAY_METHODS.find((p) => p.value === m)?.label ?? m;
}
export function channelLabel(c: string): string {
  return CHANNELS.find((p) => p.value === c)?.label ?? c;
}

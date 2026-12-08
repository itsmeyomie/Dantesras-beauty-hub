/** School terms and conditions (booking fee, no-show, late start, drop-out). Shown in the client app and at the desk.
 *  Change the wording => change the version, so we always know which text a person agreed to. */
export const SCHOOL_TERMS_VERSION = '2026-12-v1';
export const SCHOOL_TERMS_TITLE = 'Booking fee and course terms';
export const SCHOOL_TERMS: { head: string; text: string }[] = [
  { head: 'Classes', text: 'Classes run Monday to Friday. There are no classes on Saturday or Sunday.' },
  { head: 'Booking fee', text: "To hold your place you pay one month's course fee. It counts toward your course fee. It is non-refundable." },
  { head: 'If you never show up', text: 'If you do not attend at all, the booking fee is not refunded. It stays as credit for 3 months from the payment date and counts toward a new booking in that time. After 3 months the credit is forfeited.' },
  { head: 'If you arrive late', text: 'Your place is held for 7 days after the course start date, which is one school week. If you join in that time, fees are not reduced and missed days are not repeated. After 7 days the place is released and the "never show up" rule applies.' },
  { head: 'If you drop out', text: 'Fees already paid, including the booking fee, are not refunded. Fees for later months stop being charged from the month you formally tell the school in writing that you are leaving.' },
  { head: 'Agreement', text: 'By ticking the box and paying, you confirm you have read and agree to these terms. If you are under 18, a parent or guardian must agree on your behalf.' },
];

/** Christmas mode: festive look for the whole app, only inside this window (Nairobi dates, both days included).
 *  Add ?xmas=1 (on) or ?xmas=0 (off) to the address to preview it. */
export const XMAS_FROM = '2026-12-01';
export const XMAS_TO = '2027-01-02';

export function nairobiDay(d = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
export function christmasOn(d = new Date(), search = typeof location === 'undefined' ? '' : location.search): boolean {
  const q = new URLSearchParams(search).get('xmas');
  if (q === '1') return true;
  if (q === '0') return false;
  const day = nairobiDay(d);
  return day >= XMAS_FROM && day <= XMAS_TO;
}
/** put the festive class on the page (and keep it right as days pass) */
export function applySeason(): void {
  const set = () => document.documentElement.classList.toggle('xmas', christmasOn());
  set();
  setInterval(set, 30 * 60_000);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && set());
}

// Local calendar dates as YYYY-MM-DD strings (the journal's file names), weeks start on Monday.

const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseYmd = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y!, m! - 1, d!); };
export const addDays = (s: string, n: number) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
export const today = () => ymd(new Date());

/** Monday of the week that holds `s`. */
export function weekStart(s: string): string {
  const d = parseYmd(s);
  return addDays(s, -((d.getDay() + 6) % 7));
}
export const weekDays = (s: string) => Array.from({ length: 7 }, (_, i) => addDays(weekStart(s), i));

/** The month of `s` as whole weeks (Monday first), padded with days of the months around it. */
export function monthGrid(s: string): string[][] {
  const first = `${s.slice(0, 7)}-01`;
  const d = parseYmd(first);
  const last = ymd(new Date(d.getFullYear(), d.getMonth() + 1, 0));
  const weeks: string[][] = [];
  for (let w = weekStart(first); w <= last; w = addDays(w, 7)) weeks.push(weekDays(w));
  return weeks;
}
export const addMonths = (s: string, n: number) => { const d = parseYmd(`${s.slice(0, 7)}-01`); return ymd(new Date(d.getFullYear(), d.getMonth() + n, 1)); };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const monthTitle = (s: string) => `${MONTHS[parseYmd(s).getMonth()]} ${s.slice(0, 4)}`;
/** "Wednesday · Dec 16" */
export const dayTitle = (s: string) => { const d = parseYmd(s); return `${DAYS[d.getDay()]} · ${MONTHS[d.getMonth()]!.slice(0, 3)} ${d.getDate()}`; };
/** "Thu, Dec 17" */
export const shortDay = (s: string) => { const d = parseYmd(s); return `${DAYS[d.getDay()]!.slice(0, 3)}, ${MONTHS[d.getMonth()]!.slice(0, 3)} ${d.getDate()}`; };
/** "Dec 14 – 20", or "Dec 28 – Jan 3" across months. */
export function weekTitle(s: string): string {
  const [a, b] = [parseYmd(weekStart(s)), parseYmd(addDays(weekStart(s), 6))];
  const m = (d: Date) => MONTHS[d.getMonth()]!.slice(0, 3);
  return a.getMonth() === b.getMonth() ? `${m(a)} ${a.getDate()} – ${b.getDate()}` : `${m(a)} ${a.getDate()} – ${m(b)} ${b.getDate()}`;
}
/** Whole days between an ISO time and now. */
export const daysAgo = (iso: string, now = Date.now()) => Math.floor((now - new Date(iso).getTime()) / 86_400_000);

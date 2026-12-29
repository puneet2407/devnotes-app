const PALETTE = ['#F59E0B', '#10B981', '#6366F1', '#EC4899', '#0EA5E9', '#EF4444', '#8B5CF6', '#14B8A6'];

/** A stable colour dot per project (the file format has no colour field). */
export function projectColor(slug: string): string {
  let h = 0;
  for (const c of slug) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length]!;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Oct 28" for an ISO time or a YYYY-MM-DD date. */
export function shortDate(s: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(s);
  return Number.isNaN(d.getTime()) ? s : `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

export const tagList = (s: string) => s.split(',').map((t) => t.trim()).filter(Boolean);

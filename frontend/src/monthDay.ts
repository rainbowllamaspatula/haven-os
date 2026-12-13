const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

// "2026-06-30" → "30 Jun". Date-only and timezone-agnostic on purpose: we never
// build a Date from it, so the day can't drift under the browser's zone. Returns
// '' for a null or malformed date, so a tile with no date renders cleanly.
export function monthDay(date: string | null): string {
  if (!date) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!m) return '';
  const month = MONTHS[Number(m[2]) - 1];
  return month ? `${Number(m[3])} ${month}` : '';
}

/**
 * The Syncs line at the foot of the drawer, in words. Healthy is one quiet
 * line. A failing sync says which, since when, and why (Wave 5: it used to
 * leave the why in the database).
 *
 * The calendar's sweep guard speaks here too: "[holding] " means nothing is
 * broken, it is keeping rows it isn't sure about; and words on a healthy row
 * are something it did that she should know (calendar-sync/src/health.ts).
 */
import { agoWords } from './staleness.ts';

export type SyncHealth = { worker: string; ok: boolean; error?: string | null; last_ok_at: string | null };

const LONGEST = 160;
const HOLDING = '[holding] ';

/** "postbox-sync" → "Postbox". */
function nameOf(worker: string): string {
  const name = worker.replace('-sync', '');
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** The stored reason, fit for the drawer: one line, no markers or raw JSON, not a page of error. */
function reasonOf(error: string | null | undefined): string {
  let text = (error ?? '').replace(/\s+/g, ' ').trim();
  // A service's own answer is often JSON. Keep what it says, not how it's wrapped.
  text = text.replace(/:? ?\{.*$/, (json) => {
    const said = /"message" ?: ?"([^"]+)"/.exec(json);
    return said ? `: ${said[1]}` : '';
  });
  if (text.startsWith('[auth] ')) text = `Its key was refused. ${text.slice(7)}`;
  if (text.length > LONGEST) text = `${text.slice(0, LONGEST).trimEnd()}…`;
  return text && !/[.!?…]$/.test(text) ? `${text}.` : text;
}

export function syncLine(health: SyncHealth[], now: number): { bad: boolean; lines: string[] } {
  const failing = health.filter((h) => !h.ok);
  const told = health.filter((h) => h.ok && h.error).map((h) => `${nameOf(h.worker)}: ${h.error}`);
  if (!failing.length) return { bad: false, lines: ['Syncs healthy', ...told] };
  return {
    bad: true,
    lines: [...failing.map((h) => {
      if (h.error?.startsWith(HOLDING)) return `${nameOf(h.worker)}: ${h.error.slice(HOLDING.length)}`;
      const since = h.last_ok_at ? ` (last ok ${agoWords(new Date(h.last_ok_at).getTime(), now)})` : '';
      const reason = reasonOf(h.error);
      return `${nameOf(h.worker)} sync failing${since}${reason ? `: ${reason}` : ''}`;
    }), ...told],
  };
}

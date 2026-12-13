/**
 * When is what's on screen old enough to say so? (Audit improvement 2,
 * Wave 3, 6 Dec 2026.)
 *
 * A room that keeps showing its last good read when a refresh fails is doing
 * the right thing, as long as it owns up. The Hearth and Gallery
 * did, each with its own copy of the same test. The Kitchen, Birthdays,
 * Calendar and others showed old numbers as if they were live.
 *
 * This is the one test, with no screen and no clock of its own in it (the
 * time is passed in), so it can be tested. StaleRibbon.tsx draws it.
 */

/**
 * Should the room say its data is old?
 *
 *   - never, before the first good read: there is nothing on screen to be
 *     stale, and the room has its own "opening…" or "didn't answer" line
 *   - yes, once the refresh is failing (the poll counts two misses in a row)
 *   - yes, once the last good read is older than `staleMs`, whatever the
 *     reason (the poll stopped, the tab slept, the room was away)
 */
export function isStale(lastSuccessAt: number | null, failing: boolean, now: number, staleMs: number): boolean {
  if (lastSuccessAt === null) return false;
  return failing || now - lastSuccessAt > staleMs;
}

/** "just now", "4m ago", "2h ago": how long since `at`, for the ribbon. */
export function agoWords(at: number, now: number): string {
  const sec = Math.max(0, Math.round((now - at) / 1000));
  if (sec < 60) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 48) return `${hr}h ago`;
  return `${Math.round(hr / 24)}d ago`;
}

/**
 * How old is too old, for a room that refreshes every `pollMs`? Two and a
 * half refreshes, and never less than a minute: one late refresh must not
 * make the ribbon flicker.
 */
export const staleAfter = (pollMs: number): number => Math.max(60_000, Math.round(pollMs * 2.5));

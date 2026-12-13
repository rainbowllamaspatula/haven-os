/**
 * The stale ribbon: a room owning up that what it shows is old (audit
 * improvement 2, Wave 3, 6 Dec 2026). The rule is in staleness.ts.
 *
 *     const { lastSuccessAt, failing } = useVisiblePoll(load, POLL_MS, active);
 *     …
 *     <StaleRibbon lastSuccessAt={lastSuccessAt} failing={failing} staleMs={staleAfter(POLL_MS)} />
 *
 * It draws nothing while the data is fresh. It keeps its own slow clock, so
 * "updated 4m ago" moves on by itself and the ribbon appears when time
 * passes with no refresh at all, not only when a refresh fails.
 */
import { useEffect, useState } from 'react';
import { agoWords, isStale } from './staleness';

/** The time now, refreshed every `everyMs`. A room's render never reads the clock itself. */
function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

export function StaleRibbon({
  lastSuccessAt,
  failing,
  staleMs,
  className = 'room-stale',
}: {
  lastSuccessAt: number | null;
  failing: boolean;
  staleMs: number;
  /** For a room with its own ribbon look; the shared one otherwise. */
  className?: string;
}) {
  const now = useNow(20_000);
  if (lastSuccessAt === null || !isStale(lastSuccessAt, failing, now, staleMs)) return null;
  return (
    <div className={className} role="status">
      <i className="ti ti-cloud-off" aria-hidden="true" /> updated {agoWords(lastSuccessAt, Math.max(now, lastSuccessAt))}
    </div>
  );
}

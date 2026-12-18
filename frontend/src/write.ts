/**
 * The app's one way to send a write (audit improvement 1, Wave 3, 6 Dec 2026).
 * The rules are in writeAnswer.ts; this is the part that sends, and the hook
 * a room uses to run a write from a button.
 *
 *     const w = useWrite();
 *     …
 *     <button disabled={w.busy !== null} onClick={() => w.run('notes', () => post(…), reload)}>
 *       {w.busy === 'notes' ? 'Saving…' : 'Save notes'}
 *     </button>
 *     {w.problem && <p>{w.problem.text}</p>}
 *
 * What the hook guarantees, so no room has to remember to:
 *   - the button's busy state always clears, whether it worked or not
 *   - a second tap (or a second Enter) while a write is on its way does nothing
 *   - a refusal says the Worker's own words
 *   - "saved, but couldn't refresh" is never reported as "didn't save"
 */
import { useCallback, useState } from 'react';
import { api } from './api';
import { withRid } from './requestId';
import { makeRunner, readAnswer, unreachable, type Problem } from './writeAnswer';

/**
 * Send one write and read its answer. Resolves with the Worker's body, or
 * throws a WriteError (refused / failed / unreachable). `room` names who is
 * speaking when the Worker gives no words of its own ("The Kitchen").
 */
export async function sendWrite<T>(path: string, init: RequestInit, room: string): Promise<T> {
  let res: Response;
  try {
    res = await api(path, init);
  } catch {
    throw unreachable();
  }
  const body = await res.json().catch(() => null);
  return readAnswer<T>(res.status, body, room);
}

/**
 * A JSON write: the common case. Always a POST. Give it a
 * request id (requestId.ts) when it makes something new, so a retry can't
 * make two.
 */
export const postJson = <T,>(path: string, body: unknown, room: string, rid?: string): Promise<T> =>
  sendWrite<T>(rid ? withRid(path, rid) : path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, room);

export function useWrite() {
  /** Which write is on its way (the name given to run), or null. */
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  // One runner for the life of the screen. It holds the "one at a time" rule
  // itself (not in state: two taps in the same moment both see the old state).
  const [run] = useState(() => makeRunner({ busy: setBusy, problem: setProblem }));
  const clear = useCallback(() => setProblem(null), []);
  return { busy, problem, run, clear };
}

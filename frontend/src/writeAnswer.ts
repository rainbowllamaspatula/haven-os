/**
 * What a write's answer means (audit improvement 1, Wave 3, 6 Dec 2026).
 *
 * Every room had its own few lines for sending a save and reading what came
 * back, and they disagreed. One said "nothing was saved" when it could not
 * know. Several left a button on "Saving…" after a refusal. None could tell
 * "the save failed" from "it saved, but the screen couldn't refresh".
 *
 * These are the rules, in one place, with no screen in them so they can be
 * tested. `write.ts` is the part that actually sends, and the hook rooms use.
 *
 * Three ways a write can go wrong, and they are not the same:
 *
 *   refused      the Worker answered and said no (a 4xx). Nothing was saved,
 *                and its own words say why.
 *   failed       the Worker answered with a server error, or with something
 *                unreadable. It probably didn't save, but that isn't certain.
 *   unreachable  no answer came back at all. It may have saved: the request
 *                can arrive and the answer be lost on the way back.
 *
 * So only `refused` may ever tell her "nothing was saved".
 */

import { newRequestId } from './requestId';

export type WriteFailure = 'refused' | 'failed' | 'unreachable';

export class WriteError extends Error {
  kind: WriteFailure;
  status: number | null;
  /** false: definitely not saved. 'unknown': it may have been. */
  saved: false | 'unknown';
  /** What the Worker answered, when it answered at all (a refusal can carry the record as it now stands). */
  body: unknown;

  constructor(kind: WriteFailure, message: string, status: number | null, body: unknown = null) {
    super(message);
    this.name = 'WriteError';
    this.kind = kind;
    this.status = status;
    this.saved = kind === 'refused' ? false : 'unknown';
    this.body = body;
  }
}

type Body = { ok?: unknown; error?: unknown } | null | undefined;

const words = (body: Body): string | null => (body && typeof body.error === 'string' && body.error.trim() ? body.error.trim() : null);

/**
 * Read the Worker's answer to a write. Hands back the body when it worked;
 * throws a WriteError that says which of the three it was when it didn't.
 * `room` is the name used when the Worker gave no words of its own
 * ("The Kitchen").
 */
export function readAnswer<T>(status: number, body: Body, room: string): T {
  const good = status >= 200 && status < 300 && body?.ok === true;
  if (good) return body as T;
  const said = words(body);
  // A deliberate no: a 4xx, or a 2xx whose body says ok:false and why.
  const deliberateNo = (status >= 400 && status < 500) || (status < 300 && body?.ok === false && said !== null);
  if (deliberateNo) {
    throw new WriteError('refused', said ?? `${room} said no (${status}).`, status, body);
  }
  // A 5xx, or a 2xx that isn't the app's own shape (a proxy page, an empty body).
  throw new WriteError('failed', said ?? `${room} didn't answer properly (${status}).`, status, body);
}

/** No answer came back at all. */
export const unreachable = (): WriteError => new WriteError('unreachable', 'Couldn’t reach the house, so this may not have saved.', null);

// ── One attempt: the write, then the refresh ────────────────────────────────

/** What to show after an attempt; null when there is nothing to say. */
export type Problem = { kind: WriteFailure | 'not-refreshed'; text: string };

export const SAVED_NOT_REFRESHED = 'Saved, but the screen couldn’t refresh. Reopen it to see the change.';

export const problemFrom = (e: unknown): Problem =>
  e instanceof WriteError
    ? { kind: e.kind, text: e.message }
    : { kind: 'failed', text: e instanceof Error && e.message ? e.message : 'That didn’t save.' };

export type Attempt<T> = { saved: true; result: T; problem: Problem | null } | { saved: false; problem: Problem };

/**
 * Do a write, then (only if it worked) the refresh that follows it. The two
 * can fail separately, and the outcome says which:
 *
 *   the write failed          → not saved, with why
 *   saved, refresh failed     → saved, with "couldn't refresh"
 *   both worked               → saved, nothing to say
 *
 * A failed refresh never turns a save into a failure. That mix-up is how a
 * screen ends up saying "didn't save" over something that did, and she does
 * it again.
 */
export async function attempt<T>(write: () => Promise<T>, refresh?: (result: T) => unknown): Promise<Attempt<T>> {
  let result: T;
  try {
    result = await write();
  } catch (e) {
    return { saved: false, problem: problemFrom(e) };
  }
  if (refresh) {
    try {
      await refresh(result);
    } catch {
      return { saved: true, result, problem: { kind: 'not-refreshed', text: SAVED_NOT_REFRESHED } };
    }
  }
  return { saved: true, result, problem: null };
}

// ── One screen's writes, one at a time ──────────────────────────────────────

/**
 * `write` is handed the request id for this attempt (requestId.ts); a write
 * that makes something new should send it. `same` says what is being asked
 * for (the title typed, the form's fields): a retry reuses the id only if it
 * is asking for the same thing.
 */
export type Run = <T>(what: string, write: (rid: string) => Promise<T>, refresh?: (result: T) => unknown, same?: string) => Promise<boolean>;

/**
 * Makes the `run` a screen calls from its buttons. It tells the screen which
 * write is on its way (`busy`) and what, if anything, went wrong (`problem`).
 *
 * Two promises it keeps, so no screen has to remember to:
 *   - while one write is on its way, another is turned away (a second tap, or
 *     a second Enter, does nothing: it answers false and nothing is sent)
 *   - busy always clears, however the write ends
 *
 * And a third, for writes that make something new:
 *   - each attempt gets a request id. If the attempt ends without a clear
 *     answer (unreachable, or a server failure), the id is kept, and the next
 *     attempt at the same thing sends the same id. If the first one did land,
 *     the Worker hands back its answer and nothing is made twice. Once a
 *     write is known to have worked, or to have been refused, the id is done.
 *
 * Resolves true if it saved (even if the refresh after it failed), false if
 * it didn't, or if it was turned away.
 */
export function makeRunner(
  on: { busy: (what: string | null) => void; problem: (p: Problem | null) => void },
  newId: () => string = newRequestId,
): Run {
  let inFlight = false;
  // The id of an attempt whose fate is unknown, and what it was asking for.
  let kept: { what: string; same: string | undefined; rid: string } | null = null;
  return async (what, write, refresh, same) => {
    if (inFlight) return false;
    inFlight = true;
    on.busy(what);
    on.problem(null);
    const rid = kept && kept.what === what && kept.same === same ? kept.rid : newId();
    try {
      const out = await attempt(() => write(rid), refresh);
      const unknown = !out.saved && (out.problem.kind === 'unreachable' || out.problem.kind === 'failed');
      kept = unknown ? { what, same, rid } : null;
      on.problem(out.problem);
      return out.saved;
    } finally {
      inFlight = false;
      on.busy(null);
    }
  };
}

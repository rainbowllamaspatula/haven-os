/**
 * What the Gallery's sweeper should do with one stuck picture (audit 4.3,
 * Wave 4, 6 Dec 2026). The sweeper itself is in gallery.ts; this is the
 * decision, with no database in it, so it can be tested.
 *
 * A picture is made in the 30 seconds after the request that asked for it.
 * If that isn't enough the work is cut off and the row is left "pending", so
 * every minute a sweeper picks such rows up and makes the picture again on
 * its own, much longer, clock. Each time it does, the image provider bills.
 *
 * Two things were wrong with "pick up anything quiet for 60 seconds":
 *
 *   1. There was no limit. A picture that kept dying was picked up again a
 *      minute later, for ever, and each pick-up reset the 15-minute timeout
 *      that should have stopped it. It would have been billed every minute
 *      or two until someone deleted the row.
 *
 *   2. 60 seconds is right for the FIRST attempt, which cannot outlive 30.
 *      It is wrong for the sweeper's own attempts, which may fairly take two
 *      minutes: the next minute's sweep took a slow one for dead and started
 *      it again, so it was made (and billed) twice.
 *
 * So the row counts the sweeper's attempts (`sweep_attempts`). After three it
 * is closed as failed, for her to retry by hand if she wants to. And once the
 * sweeper has started an attempt, the row is left alone for five minutes.
 */

/** How long after its first attempt a pending picture is dead: past the 30-second cut-off, with room. */
export const SWEEP_DEAD_AFTER_S = 60;
/** How long the sweeper's own attempt is left to finish before it is taken for dead. */
export const SWEEP_SLOW_AFTER_S = 300;
/** How many times the sweeper makes one picture again before giving up on it. */
export const SWEEP_MAX_ATTEMPTS = 3;

export type SweepVerdict = "leave" | "redrive" | "give_up";

/** How long this row's current attempt gets before it counts as dead, in seconds. */
export function deadAfterSeconds(sweepAttempts: number | null | undefined): number {
	return (sweepAttempts ?? 0) === 0 ? SWEEP_DEAD_AFTER_S : SWEEP_SLOW_AFTER_S;
}

/** What to do with a pending row whose last attempt began at `attempted_at`. */
export function sweepVerdict(row: { attempted_at: string; sweep_attempts?: number | null }, now: number): SweepVerdict {
	const attempts = row.sweep_attempts ?? 0;
	const quietMs = now - Date.parse(row.attempted_at);
	if (!(quietMs >= deadAfterSeconds(attempts) * 1000)) return "leave"; // still within its time (or a date that can't be read)
	return attempts >= SWEEP_MAX_ATTEMPTS ? "give_up" : "redrive";
}

/** What the row says once the sweeper has given up on it. */
export const gaveUpMessage = (attempts: number) => `it was started again ${attempts} times and never finished — retry when ready`;

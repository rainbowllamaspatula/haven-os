/**
 * "This changed while you had it open" (audit 3.14, Wave 3, 6 Dec 2026).
 *
 * An edit form used to send the whole record as it stood when the form
 * opened. Open a project, Jay appends a section to the write-up, change the
 * status and save: his section was gone, with no warning. The form's old
 * copy of the write-up went back over his.
 *
 * Two halves fix it.
 *
 *   1. The app sends only the fields she changed. In that example she
 *      changed the status and Jay changed the write-up, so both survive and
 *      nobody is asked anything.
 *
 *   2. For each field she changed, the app also sends what the field held
 *      when the form opened (`_was`). If the record no longer holds that,
 *      someone changed the SAME field meanwhile. The Worker then refuses the
 *      whole save, hands back the record as it now stands, and the screen
 *      offers her both: keep mine, or use the latest. It never picks for her.
 *
 * A save with no `_was` is applied as before, so an older tab, and anything
 * else that calls these routes, keeps working.
 *
 * This file is the comparison, with no database in it, so it can be tested.
 */

/** Do two stored values say the same thing? null and "not there" count as the same. */
export function sameStored(a: unknown, b: unknown): boolean {
	const norm = (v: unknown) => (v === undefined ? null : v);
	return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

/**
 * Which of the fields she is saving were changed underneath her?
 *
 * `current` is the record as it stands now, `was` is what each field held
 * when her form opened, `patch` is what she is saving. All three in stored
 * terms (run `_was` through the same builder as the patch first).
 *
 * A field clashes only if all three disagree: the record moved off what she
 * started from, and not to what she wants. If the record already holds what
 * she wants, there is nothing to ask. A field she sent no `was` for is not
 * checked.
 */
export function clashes(
	current: Record<string, unknown>,
	was: Record<string, unknown> | null | undefined,
	patch: Record<string, unknown>,
): string[] {
	if (!was) return [];
	const out: string[] = [];
	for (const field of Object.keys(patch)) {
		if (!(field in was)) continue;
		if (sameStored(current[field], was[field])) continue; // untouched since she opened it
		if (sameStored(current[field], patch[field])) continue; // already what she wants
		out.push(field);
	}
	return out;
}

/** `_was` off a request body, if it is there and is an object. */
export function wasOf(body: Record<string, unknown>): Record<string, unknown> | null {
	const w = body._was;
	return w !== null && typeof w === "object" && !Array.isArray(w) ? (w as Record<string, unknown>) : null;
}

export const MOVED_MESSAGE = "This changed while you had it open.";

/**
 * Thrown by a room's own write when a field she is saving moved underneath
 * her. Projects and Tasks check at the door, before they call their write.
 * The Classroom's and the Kitchen's writes already hold the record when they
 * find out, so they throw this and their door answers with movedResponse.
 * Nothing has been written when it is thrown.
 */
export class Moved extends Error {
	constructor(readonly fields: string[]) {
		super(MOVED_MESSAGE);
		this.name = "Moved";
	}
}

/**
 * The refusal: 409, with the record as it now stands under `name` (the same
 * name a successful save answers with, so the screen reads it the same way)
 * and the fields that clashed.
 */
export function movedResponse(name: string, latest: unknown, fields: string[], headers: Record<string, string>): Response {
	return Response.json({ ok: false, moved: true, error: MOVED_MESSAGE, fields, [name]: latest }, { status: 409, headers });
}

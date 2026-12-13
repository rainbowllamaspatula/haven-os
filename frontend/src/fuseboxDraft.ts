/**
 * The Fuse Box's editors, and the one rule that stops them eating her words
 * (audit 3.7, Wave 2: "don't lose her words", 14 Nov 2026).
 *
 * What went wrong: every circuit reloads from the server whenever the panel
 * unlocks or the room comes back to the front, and each reload wrote the
 * server's copy straight into the editor. So the 15-minute lock firing
 * mid-sentence in Jay's core prompt, or a hop to another room and back, put
 * the saved version over the draft.
 *
 * The rule now: a fresh copy from the server goes into an editor only if she
 * hasn't changed anything there. "Changed" is worked out by comparing what is
 * in the editor with the last copy the server sent (or the last one she
 * saved). The same comparison is what puts "Unsaved changes" on screen.
 *
 * Plain logic, no screen in it, so it can be tested.
 */

/** Do two editor values say the same thing? (Strings, or plain data.) */
export const sameValue = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * Is the editor holding something the server doesn't have? `saved` is the last
 * copy the server sent or took. Before any copy has arrived there is nothing
 * of hers to lose, so that counts as not unsaved.
 */
export const isUnsaved = (current: unknown, saved: unknown): boolean => saved !== undefined && !sameValue(current, saved);

/**
 * A form that opens over a list (a memory): has she changed anything since it
 * opened? Such a form is kept when she leaves the panel, and isn't replaced by
 * another one. A closed form, or one she only looked at, holds nothing of hers.
 */
export const formHeld = (form: unknown, opened: unknown): boolean => form !== null && !sameValue(form, opened);

/**
 * A fresh copy has arrived from the server: what should the editor show?
 * Her unsaved changes if she has any; otherwise the fresh copy.
 */
export function onArrival<T>(current: T, saved: T | undefined, fresh: T): T {
  return isUnsaved(current, saved) ? current : fresh;
}

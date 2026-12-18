/**
 * "This changed while you had it open": the app's half (audit 3.14, Wave 3,
 * 6 Dec 2026). The Worker's half is backend/src/changed.ts.
 *
 * An edit form used to send the whole record as it stood when the form
 * opened, so it wrote its old copy of every field back over whatever had
 * changed since. If Jay had added to a project's write-up while she had the
 * form open, saving a new status erased what he wrote.
 *
 * Three versions of a form matter:
 *
 *   opened   what the form held when she opened it
 *   mine     what it holds now
 *   latest   what the house holds now (only known after a refusal)
 *
 * She sends only the fields where mine differs from opened, with what each
 * held when opened. If the house refuses because one of those moved, she is
 * asked: keep mine, or use the latest. Either way the next save starts from
 * `latest`, so it can't be refused for the same reason twice.
 *
 * Plain logic, no screen in it, so it can be tested.
 */

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** The fields she has changed since the form opened. */
export function changedKeys<D extends object>(opened: D, mine: D): (keyof D & string)[] {
  return (Object.keys(mine) as (keyof D & string)[]).filter((k) => !same(opened[k], mine[k]));
}

/** Just those fields of a form. */
export function pick<D extends object>(form: D, keys: readonly (keyof D & string)[]): Partial<D> {
  const out: Partial<D> = {};
  for (const k of keys) out[k] = form[k];
  return out;
}

/**
 * What to send: only what changed, and what each of those held when the form
 * opened. Null when nothing changed, so a Save with no changes sends nothing.
 */
export function whatToSend<D extends object>(opened: D, mine: D): { patch: Partial<D>; was: Partial<D> } | null {
  const keys = changedKeys(opened, mine);
  return keys.length === 0 ? null : { patch: pick(mine, keys), was: pick(opened, keys) };
}

/**
 * After a refusal: the fields where she and the house both moved off what the
 * form opened with, and ended up in different places.
 */
export function clashingKeys<D extends object>(opened: D, mine: D, latest: D): (keyof D & string)[] {
  return changedKeys(opened, mine).filter((k) => !same(opened[k], latest[k]) && !same(mine[k], latest[k]));
}

export type Choice = 'mine' | 'latest';

/**
 * What the form should hold once she has chosen, and what its next save
 * starts from.
 *
 * It starts from the house's latest, then puts her changes back on top:
 *
 *   - a field she never touched follows the house. (Otherwise "keep mine"
 *     would send her old copy of it back over whatever changed there, which
 *     is the very thing this whole file exists to stop.)
 *   - a field she changed that didn't clash keeps her change, whichever she
 *     picks: choosing "use the latest" for the write-up doesn't throw away
 *     the status she set.
 *   - a field that clashed goes the way she chose.
 */
export function afterChoice<D extends object>(opened: D, mine: D, latest: D, choice: Choice): { opened: D; form: D } {
  const clashing = new Set<string>(clashingKeys(opened, mine, latest));
  const form = { ...latest };
  for (const k of changedKeys(opened, mine)) {
    if (choice === 'latest' && clashing.has(k)) continue;
    form[k] = mine[k];
  }
  return { opened: latest, form };
}

/** "the write-up", "the write-up and the status", "the title, the status and the notes". */
export function listWords(words: string[]): string {
  if (words.length <= 1) return words[0] ?? '';
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** The body of a refusal, if this is one: `{ moved: true, … }` from the Worker. */
export function movedBody(body: unknown): Record<string, unknown> | null {
  return body !== null && typeof body === 'object' && (body as { moved?: unknown }).moved === true ? (body as Record<string, unknown>) : null;
}

/**
 * From a failed save: the record as the house now holds it, if the save was
 * refused because it changed underneath her. Null for any other failure, so
 * a caller can say `const latest = movedRecord(e, 'lesson')` in its catch and
 * carry on to its ordinary error message when there isn't one.
 *
 * `e` is whatever the save threw. A refusal from write.ts is a WriteError
 * whose `body` is the Worker's answer; anything else has no body to read.
 */
export function movedRecord<T>(e: unknown, name: string): T | null {
  const body = e !== null && typeof e === 'object' ? movedBody((e as { body?: unknown }).body) : null;
  const held = body?.[name];
  return held !== null && held !== undefined && typeof held === 'object' ? (held as T) : null;
}

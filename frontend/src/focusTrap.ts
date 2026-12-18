/**
 * Keeping the Tab key inside an open sheet (audit improvement 5, Wave 3,
 * 6 Dec 2026). Plain logic, so it can be tested; useSheet.ts applies it.
 *
 * Without this, Tab walks out of an open sheet into the room behind it:
 * the keyboard ends up on a button she can't see, under the dim layer.
 */

/** What Tab can land on inside a sheet. */
export const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(', ');

/**
 * Where should Tab go?
 *
 * `count` is how many things in the sheet can take focus, `index` is which of
 * them has it now (-1 when focus is on the sheet itself, or somehow outside),
 * `backwards` is Shift+Tab.
 *
 *   a number  → move focus to that one (the browser's own move is cancelled)
 *   'sheet'   → nothing inside can take focus: keep it on the sheet itself
 *   null      → let the browser do what it would do anyway
 *
 * Only the two ends need help: forwards off the last wraps to the first,
 * backwards off the first wraps to the last. Everything in between is the
 * browser's ordinary Tab.
 */
export function trapTarget(count: number, index: number, backwards: boolean): number | 'sheet' | null {
  if (count <= 0) return 'sheet';
  if (backwards) return index <= 0 ? count - 1 : null;
  if (index === -1) return 0;
  return index >= count - 1 ? 0 : null;
}

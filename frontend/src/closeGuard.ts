/**
 * The small guard for a sheet with unsaved edits (Wave 2, audit 4.7,
 * 14 Nov 2026): closing asks first.
 *
 * What went wrong: a tap on the dim strip above a Classroom sheet, or the
 * phone's Back button, closed it at once — taking a half-written set of
 * lesson notes with it. The Dressing Room's forms did the same.
 *
 * This is deliberately small: a rule, and a hook that applies it. Each room
 * draws its own two-button question in its own styles. The shared sheet and
 * dialog component is Wave 3's job, not this.
 *
 * Every way out of a sheet (the dim strip, the X, Back) goes through
 * requestClose, so there is no way out that skips the question.
 */
import { useCallback, useState } from 'react';

/** What a request to close does: ask first if something is unsaved, else close. */
export const closeRequest = (dirty: boolean): 'ask' | 'close' => (dirty ? 'ask' : 'close');

/** The question stays up only while there is still something unsaved. */
export const stillAsking = (asked: boolean, dirty: boolean): boolean => asked && dirty;

/**
 * A form's fields as one comparable value. A form is "dirty" when this differs
 * from what it was when the form opened.
 */
export const fieldsKey = (...fields: unknown[]): string => JSON.stringify(fields);

export function useCloseGuard(dirty: boolean, onClose: () => void) {
  const [asked, setAsked] = useState(false);
  // Saved, or typed back to how it was, while the question was up: it's moot.
  if (asked && !dirty) setAsked(false);
  const requestClose = useCallback(() => {
    if (closeRequest(dirty) === 'ask') setAsked(true);
    else onClose();
  }, [dirty, onClose]);
  const keepEditing = useCallback(() => setAsked(false), []);
  return { asking: stillAsking(asked, dirty), requestClose, keepEditing };
}

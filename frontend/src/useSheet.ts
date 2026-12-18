/**
 * What every sheet and side panel does, in one place (audit improvement 5,
 * Wave 3, 6 Dec 2026).
 *
 * The Classroom, the Dressing Room, the Kitchen and others each drew
 * their own sheet and each wired up their own way out. Between them they
 * disagreed: some asked before closing over unsaved edits and some didn't,
 * none answered the Escape key, and none kept the Tab key inside, so on the
 * big monitor the keyboard could wander onto buttons hidden behind the sheet.
 *
 * A room keeps its own look. It asks this hook for the behaviour:
 *
 *     const sheet = useSheet(onClose, { dirty, rank: 40 });
 *     <div className="kt__scrim" {...sheet.scrim}>
 *       <div className="kt__sheet" aria-label={title} {...sheet.panel}>
 *         <button onClick={sheet.requestClose}>×</button>
 *         {sheet.asking && <…the room's own "not saved yet" strip…>}
 *
 * What it gives every sheet:
 *   - one way out. The dim layer, the X, the phone's Back button and Escape
 *     all go through requestClose, which asks first if `dirty` is true.
 *   - Tab stays inside the sheet (focusTrap.ts).
 *   - focus moves into the sheet when it opens, and back to where it was
 *     when it closes.
 */
import { useCallback, useEffect, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { useBackLayer } from './hooks';
import { useCloseGuard } from './closeGuard';
import { FOCUSABLE, trapTarget } from './focusTrap';

const onScreen = (el: HTMLElement) => el.offsetParent !== null || el === document.activeElement;

export function useSheet(onClose: () => void, opts: { dirty?: boolean; rank?: number } = {}) {
  const { dirty = false, rank = 40 } = opts;
  const guard = useCloseGuard(dirty, onClose);
  useBackLayer(true, guard.requestClose, rank);

  // The sheet's own element, once it is on the page.
  const [el, setEl] = useState<HTMLElement | null>(null);

  // What had focus before the sheet opened: the button that opened it, usually.
  // Read on the first render, before the sheet is on the page, because a field
  // inside that focuses itself would otherwise already have taken it.
  const [before] = useState<HTMLElement | null>(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));

  // Focus comes into the sheet when it opens (unless something inside already
  // took it, like a field that focuses itself), and goes back when it closes.
  useEffect(() => {
    if (!el) return;
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });
    return () => {
      if (before && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [el]);

  const { requestClose } = guard;
  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      if (e.key === 'Escape') {
        // Only this sheet: one opened on top of another closes alone.
        e.stopPropagation();
        requestClose();
        return;
      }
      if (e.key !== 'Tab') return;
      e.stopPropagation();
      const sheet = e.currentTarget;
      const items = [...sheet.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(onScreen);
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const to = trapTarget(items.length, active ? items.indexOf(active) : -1, e.shiftKey);
      if (to === null) return;
      e.preventDefault();
      (to === 'sheet' ? sheet : items[to]).focus();
    },
    [requestClose],
  );

  return {
    /** True while the "not saved yet" question should be showing. */
    asking: guard.asking,
    /** Every way out calls this. */
    requestClose: guard.requestClose,
    keepEditing: guard.keepEditing,
    /** Spread on the dim layer behind the sheet. */
    scrim: { onClick: guard.requestClose },
    /** Spread on the sheet itself (give it an aria-label too). */
    panel: {
      ref: setEl,
      role: 'dialog' as const,
      'aria-modal': true,
      tabIndex: -1,
      'data-sheet': '',
      onClick: (e: MouseEvent) => e.stopPropagation(),
      onKeyDown,
    },
  };
}

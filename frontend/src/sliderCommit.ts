/**
 * A slider that sends its value to the house (audit improvement 6, Wave 3,
 * 6 Dec 2026): the Hearth's dimmers and a music room's volume.
 *
 * Both showed a "draft" value while her finger was on the slider and sent one
 * request when she let go. Both then got the ending wrong, differently:
 *
 *   - Hearth: a second change while the first was still settling was dropped
 *     without a word, and the slider snapped back to the first value.
 *   - Music: the draft was thrown away the moment the request
 *     returned, a second and a half before the house was read again, so the
 *     slider jumped back to the old volume and then forward to the new one.
 *
 * The rules, once, for both:
 *
 *   - The slider shows her value from the first touch until the house has
 *     been read again after the LAST thing she asked for. No jumping back.
 *   - Latest wins. A change made while one is on its way is not dropped: it
 *     is sent as soon as the first has gone. If several pile up, only the
 *     newest is sent (the ones in between were never where she left it).
 *   - A failed send lets go of her value, so the slider shows what the house
 *     really has, and is flagged so the row can say "didn't take".
 *   - If she is dragging again when a send settles, her new drag is kept.
 *
 * Plain logic with no screen and no timers of its own, so it can be tested.
 * useSliders.ts wraps it for React.
 */

export type SliderView = {
  /** Her value per slider, while it differs (or may differ) from the house's. */
  drafts: Record<string, number>;
  /** Sliders with a change on its way or settling. */
  sending: Record<string, boolean>;
  /** Sliders whose last change failed. */
  failed: Record<string, boolean>;
};

export const NO_SLIDERS: SliderView = { drafts: {}, sending: {}, failed: {} };

export type Sliders = {
  /** Her finger is moving the slider: show this, send nothing. */
  drag: (key: string, value: number) => void;
  /** She let go (or pressed an arrow key): send this. Resolves when it has settled. */
  commit: (key: string, value: number) => Promise<void>;
  /** Stop flagging a slider as failed (the "didn't take" flash has run its course). */
  clearFailed: (key: string) => void;
};

export function makeSliders(opts: {
  /** Send one value to the house. Throws if the house says no or can't be reached. */
  send: (key: string, value: number) => Promise<void>;
  /** Wait for the house to settle and read it again. */
  settle: () => Promise<unknown>;
  /** Called with the new view every time something changes. */
  show: (view: SliderView) => void;
}): Sliders {
  const drafts: Record<string, number> = {};
  const sending: Record<string, boolean> = {};
  const failed: Record<string, boolean> = {};
  const queued: Record<string, number> = {};
  const emit = () => opts.show({ drafts: { ...drafts }, sending: { ...sending }, failed: { ...failed } });

  const commit = async (key: string, value: number): Promise<void> => {
    drafts[key] = value;
    if (sending[key]) {
      // One is already on its way: remember this as the newest, and it goes next.
      queued[key] = value;
      emit();
      return;
    }
    sending[key] = true;
    delete failed[key];
    emit();

    let last = value;
    let ok = true;
    try {
      for (;;) {
        await opts.send(key, last);
        if (!(key in queued)) break;
        const next = queued[key];
        delete queued[key];
        if (next === last) break; // she came back to the value just sent
        last = next;
      }
    } catch {
      ok = false;
      delete queued[key]; // nothing more goes out on the back of a failure
    }
    if (!ok) failed[key] = true;

    try {
      await opts.settle();
    } catch {
      /* a failed re-read is the stale ribbon's business, not the slider's */
    }

    // Something she asked for while the house was settling: go round again,
    // still holding her value on screen.
    if (ok && key in queued) {
      const next = queued[key];
      delete queued[key];
      delete sending[key];
      return commit(key, next);
    }

    // Let go of her value: the house has been read since, so the slider can
    // follow it again. Unless she is already dragging somewhere new.
    if (!ok || drafts[key] === last) delete drafts[key];
    delete sending[key];
    emit();
  };

  return {
    drag(key, value) {
      drafts[key] = value;
      emit();
    },
    commit,
    clearFailed(key) {
      if (!(key in failed)) return;
      delete failed[key];
      emit();
    },
  };
}

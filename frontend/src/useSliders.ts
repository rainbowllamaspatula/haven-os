/**
 * The React side of the shared slider rules (sliderCommit.ts): the Hearth's
 * dimmers and a music room's volume.
 *
 *     const sliders = useSliders({ send, settle, flashMs });
 *     const shown = sliders.view.drafts[key] ?? valueFromTheHouse;
 *     <input type="range" value={shown}
 *       onChange={(e) => sliders.drag(key, Number(e.target.value))}
 *       onPointerUp={(e) => void sliders.commit(key, Number(e.target.value))} />
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { makeSliders, NO_SLIDERS, type SliderView, type Sliders } from './sliderCommit';

export function useSliders(opts: {
  /** Send one value to the house. Throws if it didn't take. */
  send: (key: string, value: number) => Promise<void>;
  /** Wait for the house to settle and read it again. */
  settle: () => Promise<unknown>;
  /** How long a slider stays flagged as failed. */
  flashMs: number;
}) {
  const [view, setView] = useState<SliderView>(NO_SLIDERS);
  // The latest send/settle, so the one set of sliders made below always calls
  // the room's current functions.
  const latest = useRef(opts);
  useEffect(() => {
    latest.current = opts;
  }, [opts]);

  // One set of sliders for the life of the room, made on first use (from an
  // event, never during a render).
  const made = useRef<Sliders | null>(null);
  const sliders = useCallback((): Sliders => {
    if (made.current) return made.current;
    const flash: Record<string, number> = {};
    const s = makeSliders({
      send: (key, value) => latest.current.send(key, value),
      settle: () => latest.current.settle(),
      show: (v) => {
        setView(v);
        // Each failure is flagged for a moment, then cleared.
        for (const key of Object.keys(v.failed)) {
          if (flash[key]) continue;
          flash[key] = window.setTimeout(() => {
            delete flash[key];
            s.clearFailed(key);
          }, latest.current.flashMs);
        }
      },
    });
    made.current = s;
    return s;
  }, []);

  const drag = useCallback((key: string, value: number) => sliders().drag(key, value), [sliders]);
  const commit = useCallback((key: string, value: number) => sliders().commit(key, value), [sliders]);
  return { view, drag, commit };
}

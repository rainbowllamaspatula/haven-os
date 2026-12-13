/**
 * What every Fuse Box circuit shares: how it's opened, how it talks to the
 * panel's routes, and the rule that stops a reload eating an unsaved edit.
 */
import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { apiUrl } from '../api';
import { isUnsaved, onArrival } from '../fuseboxDraft';

/**
 * A circuit's component is mounted once, when the panel is first unlocked, and
 * stays mounted: closed, it shows nothing but keeps what she has typed. So an
 * unsaved edit survives going back to the board, the 15-minute lock and a trip
 * to another room. Don't mount one only while it's open.
 */
export type CircuitProps = {
  /** This is the circuit on show. */
  open: boolean;
  /** The panel is unlocked and is the room on screen: it may ask the server. */
  ready: boolean;
  onBack: () => void;
};

// The panel's own fetch. A locked 401 (body carries `locked: true`) means
// the 15-minute token lapsed — that's the caller's cue to re-prompt, never
// a reason to reload. A 401 WITHOUT the marker is the house session dying
// under us, which gets api.ts's treatment: reload into the front door.
export async function fbFetch(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(apiUrl(path), init);
  if (res.status === 401 && import.meta.env.PROD) {
    const body = await res
      .clone()
      .json()
      .catch(() => null);
    if (!body?.locked) location.reload();
  }
  return res;
}

// ── Unsaved edits (Wave 2, audit 3.7 — the rule is in fuseboxDraft.ts) ────
/**
 * For each editor in a circuit, the last copy the server sent or took. A
 * reload puts a fresh copy into an editor only when she hasn't changed
 * anything there; the same comparison is what shows "Unsaved changes". The ref
 * is for the loaders (they must not re-run because a copy arrived); the state
 * is for the screen.
 */
export function useSavedCopies() {
  const savedRef = useRef<Record<string, unknown>>({});
  const [savedCopy, setSavedCopy] = useState<Record<string, unknown>>({});
  const markSaved = useCallback((key: string, value: unknown) => {
    savedRef.current = { ...savedRef.current, [key]: value };
    setSavedCopy(savedRef.current);
  }, []);
  const arrive = useCallback(
    <T,>(key: string, fresh: NoInfer<T>, set: Dispatch<SetStateAction<T>>) => {
      const before = savedRef.current[key] as T | undefined;
      markSaved(key, fresh);
      set((current) => onArrival(current, before, fresh));
    },
    [markSaved],
  );
  const unsaved = (key: string, current: unknown) => isUnsaved(current, savedCopy[key]);
  // Discard: put the saved copy back in the editor.
  const discard = <T,>(key: string, set: Dispatch<SetStateAction<T>>) => {
    if (key in savedRef.current) set(savedRef.current[key] as T);
  };
  return { savedCopy, markSaved, arrive, unsaved, discard };
}

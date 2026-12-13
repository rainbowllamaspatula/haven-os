/**
 * Shared room hooks — the patterns the first rooms each
 * hand-rolled, extracted once so they can't drift apart again (per-key pending in
 * one room vs a whole-room lockout in another; colliding flash timers; a stale
 * read overwriting a fresh one). Every future room inherits these instead of
 * re-earning the bugs.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { without } from './without.ts';

// ── useReadSequence ──────────────────────────────────────────────────────────
// A monotonic counter that makes a room's refresh safe against itself: begin()
// stamps a read, isCurrent() tells it whether a newer read has started since. A
// slow older read then bails instead of overwriting a newer one's fresh state
// ("flickers to a lie" — seen when a settle-read and a poll-read race). Shared by
// the poll and the settled action, so ALL reads honour the newest.
export function useReadSequence() {
  const seq = useRef(0);
  return useMemo(
    () => ({
      begin: () => ++seq.current,
      isCurrent: (s: number) => s === seq.current,
    }),
    [],
  );
}

// ── useVisiblePoll ───────────────────────────────────────────────────────────
// The load + interval + visibilitychange + cleanup pattern, plus two things the
// hand-rolled copies lacked: JITTER (so several rooms/tiles don't stampede the
// same tick) and ERROR BACKOFF (double the interval after consecutive failures,
// reset on success — a dead connection stops hammering). `fn` returns true on a
// good read, false on a failed one. Returns the poll's health for a stale ribbon.
const POLL_FAIL_BACKOFF_CAP = 4; // ×16 max
const STALE_FAIL_THRESHOLD = 2; // consecutive failures before "failing" is true

export function useVisiblePoll(
  fn: () => Promise<boolean>,
  baseMs: number,
  active: boolean,
): { lastSuccessAt: number | null; failing: boolean } {
  const fnRef = useRef(fn);
  useEffect(() => {
    fnRef.current = fn;
  }, [fn]);

  const [lastSuccessAt, setLastSuccessAt] = useState<number | null>(null);
  const [failing, setFailing] = useState(false);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let timer: number | undefined;
    let running = false;
    let fails = 0;

    // One loop, ever: at most one timer waiting and one read in flight. A run
    // can start from the timer OR from the app coming back to the front, so
    // each start cancels the timer that was waiting — otherwise every return
    // to the app left the old chain alive and added a new one (audit 3.2).
    const clearPending = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };

    const schedule = () => {
      clearPending();
      const interval = baseMs * 2 ** Math.min(fails, POLL_FAIL_BACKOFF_CAP);
      const withJitter = interval + interval * 0.15 * Math.random();
      timer = window.setTimeout(() => {
        timer = undefined;
        if (document.visibilityState === 'visible') void run();
        else schedule(); // hidden: don't fetch, just keep the loop alive
      }, withJitter);
    };

    const run = async () => {
      if (cancelled || running) return; // a read already in flight will schedule the next
      running = true;
      clearPending();
      let ok: boolean;
      try {
        ok = await fnRef.current();
      } catch {
        ok = false;
      }
      running = false;
      if (cancelled) return;
      if (ok) {
        fails = 0;
        setLastSuccessAt(Date.now());
        setFailing(false);
      } else {
        fails += 1;
        setFailing(fails >= STALE_FAIL_THRESHOLD);
      }
      schedule();
    };

    void run(); // initial load
    const onVis = () => {
      if (document.visibilityState === 'visible') void run();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      clearPending();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [active, baseMs]);

  return { lastSuccessAt, failing };
}

// ── useRun, useOnShow, useNow ────────────────────────────────────────────────
// "Load this when the room opens" in one place. Each runs the newest version of
// the function it was given, so what it reads is never out of date, and only
// the key decides when.

/** Run `fn` on mount and whenever `key` changes. A null key waits. */
export function useRun(fn: () => void, key: string | number | null): void {
  const fnRef = useRef(fn);
  useEffect(() => {
    fnRef.current = fn;
  }, [fn]);
  useEffect(() => {
    if (key !== null) fnRef.current();
  }, [key]);
}

/** Run `fn` on leaving: when `here` stops being true. */
export function useOnLeave(here: boolean, fn: () => void): void {
  const fnRef = useRef(fn);
  useEffect(() => {
    fnRef.current = fn;
  }, [fn]);
  useEffect(() => {
    if (!here) return;
    return () => fnRef.current();
  }, [here]);
}

/** Run `fn` when a room opens, when `key` changes while it's open, and when the app comes back to the front. */
export function useOnShow(active: boolean, fn: () => void, key: string | number = ''): void {
  const fnRef = useRef(fn);
  useEffect(() => {
    fnRef.current = fn;
  }, [fn]);
  useEffect(() => {
    if (!active) return;
    fnRef.current();
    const onVis = () => {
      if (document.visibilityState === 'visible') fnRef.current();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [active, key]);
}

/** The time, for "open for 5 min" lines: fresh when the room opens, then every `everyMs`. */
export function useNow(active: boolean, everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useRun(() => setNow(Date.now()), active ? 'open' : null);
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(t);
  }, [active, everyMs]);
  return now;
}

// ── useSettledAction ─────────────────────────────────────────────────────────
// The honest-control pattern: mark a control pending, fire, then ALWAYS re-read
// so it shows the real resulting state — never an optimistic fake. Keyed, so one
// control settling never locks the whole room (a music room's old
// whole-room lockout). Fixes the Hearth's colliding flash timers (ref-held, one
// per key) and gates the settle + trailing reads on `active` so a control acted
// on just before leaving the room can't fire a read into a hidden room.
//
// `run(key, fn)`: fn does the POST and throws on failure. On failure the control
// flashes "didn't take" (the caller reads `failed[key]`); either way the room's
// `refresh` runs after settleMs, then again after trailingMs (the slow-settle
// straggler catch). Re-entry for a key already in flight is dropped.
export function useSettledAction(opts: {
  settleMs: number;
  trailingMs: number;
  flashMs: number;
  active: boolean;
  refresh: () => Promise<unknown>;
  // Optional: the failure reason per key, for rooms that show it (the Listening
  // Room's NO_ACTIVE_DEVICE message) rather than a plain "didn't take".
  onError?: (key: string, err: unknown) => void;
}): {
  // gate (default true) drops a stacked commit for a key already in flight — right
  // for a dimmer/volume drag. Pass false to let a control queue (three quick Next
  // taps each fire); pending stays true until the last settles.
  run: (key: string, fn: () => Promise<void>, gate?: boolean) => Promise<void>;
  pending: Record<string, boolean>;
  failed: Record<string, boolean>;
} {
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  // Per-key in-flight COUNT (not a Set) so an ungated key can have several commits
  // running at once and pending clears only when the last one settles.
  const inFlight = useRef<Record<string, number>>({});
  const flashTimers = useRef<Record<string, number>>({});

  const optsRef = useRef(opts);
  useEffect(() => {
    optsRef.current = opts;
  }, [opts]);

  const run = useCallback(async (key: string, fn: () => Promise<void>, gate = true) => {
    if (gate && (inFlight.current[key] ?? 0) > 0) return; // a commit for this control is already running
    inFlight.current[key] = (inFlight.current[key] ?? 0) + 1;
    setPending((p) => ({ ...p, [key]: true }));
    try {
      await fn();
    } catch (err) {
      console.error(`action ${key} failed:`, err);
      optsRef.current.onError?.(key, err);
      setFailed((f) => ({ ...f, [key]: true }));
      if (flashTimers.current[key]) clearTimeout(flashTimers.current[key]);
      flashTimers.current[key] = window.setTimeout(() => {
        setFailed((f) => without(f, key));
        delete flashTimers.current[key];
      }, optsRef.current.flashMs);
    } finally {
      await new Promise((r) => setTimeout(r, optsRef.current.settleMs));
      // Reads gated on active — never fetch into a room the user has left.
      if (optsRef.current.active) await optsRef.current.refresh();
      const trailing = optsRef.current.trailingMs;
      window.setTimeout(() => {
        if (optsRef.current.active) void optsRef.current.refresh();
      }, trailing);
      const n = (inFlight.current[key] ?? 1) - 1;
      if (n <= 0) {
        delete inFlight.current[key];
        setPending((p) => without(p, key));
      } else {
        inFlight.current[key] = n;
      }
    }
  }, []);

  return { run, pending, failed };
}

// ── agoLabel ─────────────────────────────────────────────────────────────────
// "updated Xm ago" for the stale-honesty ribbon. Shared so every room says it
// the same way.
export function agoLabel(ms: number): string {
  const sec = Math.round((Date.now() - ms) / 1000);
  if (sec < 60) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  return `${hr}h ago`;
}

// ── useBackLayer ─────────────────────────────────────────────────────────────
// The phone's Back button steps back through the app instead of closing it.
// Anything that counts as "a screen deeper" (a room off the Front Room, the
// drawer, an open tool, an open message, a Notebook page) registers here with
// how many levels deep it is; the registry keeps exactly that many history
// entries above the base, each stamped { valeDepth: n }. Back pops one entry and
// the registry asks the top-most layer to close; closing from the UI instead
// trims the spare entries with history.go(). The history is anonymous — only the
// depth count matters — so a layer closing out of order is fine.
//
// rank orders layers that are open together: the drawer (100) sits over
// everything, a room's own sub-views (the default, 30) over an open Workshop
// tool (20), and both over the room itself (10). (Child effects run before
// the parent's, so registration order alone can't decide it.) Ties go to the
// most recently opened.
type BackLayer = { count: number; rank: number; seq: number; onBack: () => void };
const backLayers = new Map<number, BackLayer>();
let backLayerIds = 0;
let backSeq = 0;
const stateDepth = (s: unknown) => {
  const d = (s as { valeDepth?: unknown } | null)?.valeDepth;
  return typeof d === 'number' && d > 0 ? d : 0;
};
// The depth the history actually holds above the base (a reload mid-stack
// starts above 0; the first reconcile walks it back down).
let historyDepth = typeof window === 'undefined' ? 0 : stateDepth(window.history.state);
let backGoing = false; // a programmatic history.go() is in flight
let reconcileQueued = false;

const wantedDepth = () => {
  let n = 0;
  for (const l of backLayers.values()) n += l.count;
  return n;
};

function reconcileBack() {
  reconcileQueued = false;
  if (backGoing) return; // the popstate it raises reconciles again
  const want = wantedDepth();
  if (want > historyDepth) {
    for (let d = historyDepth + 1; d <= want; d++) {
      window.history.pushState({ ...(window.history.state ?? {}), valeDepth: d }, '');
    }
    historyDepth = want;
  } else if (want < historyDepth) {
    backGoing = true;
    window.history.go(want - historyDepth);
  }
}
function queueReconcile() {
  if (reconcileQueued) return;
  reconcileQueued = true;
  // Deferred so a layer closing and another opening in one commit (drawer →
  // room) settle into one move instead of a go() racing a pushState.
  window.setTimeout(reconcileBack, 0);
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', (e) => {
    historyDepth = stateDepth(e.state);
    if (backGoing) {
      backGoing = false; // our own trim landing — nothing to close
      queueReconcile();
      return;
    }
    // Back (or forward) from outside: close top layers until the app is no
    // deeper than the history. flushSync so each close lands (and its layout
    // effect re-registers the layer's new count) before picking the next.
    for (let guard = 0; guard < 10 && wantedDepth() > historyDepth; guard++) {
      let top: BackLayer | null = null;
      for (const l of backLayers.values()) {
        if (l.count > 0 && (!top || l.rank > top.rank || (l.rank === top.rank && l.seq > top.seq))) top = l;
      }
      if (!top) break;
      const before = wantedDepth();
      flushSync(() => top.onBack());
      if (wantedDepth() === before) break; // it wouldn't close; the reconcile re-pushes
    }
    queueReconcile();
  });
}

export function useBackLayer(levels: number | boolean, onBack: () => void, rank = 30) {
  const count = typeof levels === 'boolean' ? (levels ? 1 : 0) : Math.max(0, levels);
  const onBackRef = useRef(onBack);
  useLayoutEffect(() => {
    onBackRef.current = onBack;
  }, [onBack]);
  const [id] = useState(() => ++backLayerIds);
  useLayoutEffect(() => {
    const prev = backLayers.get(id);
    if (count === 0) backLayers.delete(id);
    else
      backLayers.set(id, {
        count,
        rank,
        seq: prev && prev.count >= count ? prev.seq : ++backSeq,
        onBack: () => onBackRef.current(),
      });
    queueReconcile();
  }, [id, count, rank]);
  useLayoutEffect(
    () => () => {
      if (backLayers.delete(id)) queueReconcile();
    },
    [id],
  );
}

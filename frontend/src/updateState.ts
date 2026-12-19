/**
 * How an update is going: the version the house is on, the newer one that's ready, if there
 * is one, and the one being built, if one is.
 * The Updates page finds out (fusebox/house.ts) and the drawer's line follows it
 * (UpdateNotice.tsx). It's out here because the drawer mustn't bring the Fuse Box's own
 * code with it.
 */
import { useSyncExternalStore } from 'react';

export type Going = { running: string | null; ready: string | null; building: string | null };

let going: Going = { running: null, ready: null, building: null };
const listeners = new Set<() => void>();

export function setGoing(now: Going): void {
  going = now;
  listeners.forEach((tell) => tell());
}

const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};

export const useGoing = () => useSyncExternalStore(subscribe, () => going);

/**
 * The version the drawer's line is about, or null for no line. The Updates page asks GitHub
 * whenever it's opened, and the line only now and then, so either can know first: the newer
 * of the two, until the house is on it.
 */
export function drawerVersion(heard: string | null, { running, ready }: Going): string | null {
  const newest = [heard, ready].filter((v) => v !== null).sort(byVersion).at(-1);
  return newest && (!running || byVersion(newest, running) > 0) ? newest : null;
}

const byVersion = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

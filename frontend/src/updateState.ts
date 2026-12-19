/**
 * How an update is going: the version the house is on, and the one being built, if one is.
 * The Updates page finds out (fusebox/house.ts) and the drawer's line follows it
 * (UpdateNotice.tsx). It's out here because the drawer mustn't bring the Fuse Box's own
 * code with it.
 */
import { useSyncExternalStore } from 'react';

type Going = { running: string | null; building: string | null };

let going: Going = { running: null, building: null };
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

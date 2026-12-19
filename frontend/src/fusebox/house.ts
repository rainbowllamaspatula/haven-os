/**
 * What the Updates, Rooms and Keys pages, and the board itself, all want to know:
 * which rooms this house has, which keys are waiting, and whether there's a newer Haven. Asked once and
 * shared, so the board and the page never disagree.
 */
import { useSyncExternalStore } from 'react';
import { api } from '../api';
import { setGoing } from '../updateState';
import { fbFetch } from './shared';

/** One answer, and everyone who's waiting for it. */
function shared<T>() {
  let now: T | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => now,
    set: (next: T) => {
      now = next;
      listeners.forEach((tell) => tell());
    },
    subscribe: (tell: () => void) => {
      listeners.add(tell);
      return () => void listeners.delete(tell);
    },
  };
}

// ── The rooms ───────────────────────────────────────────────────────────────

const rooms = shared<readonly string[]>();
export const setHouseRooms = rooms.set;
/** The rooms this house has, by name. Null until it's known. */
export const useHouseRooms = () => useSyncExternalStore(rooms.subscribe, rooms.get);

/** Asks the house which rooms it has. A failure leaves what was known. */
export async function loadHouseRooms(): Promise<void> {
  try {
    const d = await (await api('/rooms')).json();
    if (Array.isArray(d?.rooms)) rooms.set(d.rooms.map((r: { name: string }) => r.name));
  } catch {
    // The board shows every circuit until it knows better.
  }
}

// ── Keys waiting ────────────────────────────────────────────────────────────

/** A key to ask for, or two that go together, and what it's for (backend house-asks.ts). */
export type WaitingKey = { id: string; keys: string[]; rooms: string[]; extra?: 'memory' | 'voice' };

const waiting = shared<WaitingKey[]>();
export const setWaiting = waiting.set;
export const useWaiting = () => useSyncExternalStore(waiting.subscribe, waiting.get);

/** Asks the house, and gives the answer back. A failure leaves what was known. */
export async function loadWaiting(): Promise<WaitingKey[]> {
  try {
    const d = await (await fbFetch('/fusebox/waiting')).json();
    if (d.ok) waiting.set(d.waiting);
  } catch {
    // The Keys page still lists every key, set or not.
  }
  return waiting.get() ?? [];
}

// ── Updates ─────────────────────────────────────────────────────────────────

/** Something only the owner can put right, and what: the page says how. */
export type Needs = 'paste' | 'address';

export type Updates = {
  /** The version that's running. Null in the sandbox. */
  running: string | null;
  newest: string | null;
  /** The newest isn't the one that's running. */
  waiting: boolean;
  news: { version: string; date: string; new: string[] }[];
  now: { to: string; state: 'building' | 'done' | 'failed'; at: string; why?: string } | null;
  needs: Needs | null;
  /** Why it couldn't look for a newer one. */
  problem?: string;
};

const updates = shared<Updates>();
export const useUpdates = () => useSyncExternalStore(updates.subscribe, updates.get);

/** Asks the house. Says what went wrong, or null. */
export async function loadUpdates(): Promise<string | null> {
  try {
    const d = await (await fbFetch('/fusebox/updates')).json();
    if (!d.ok) return d.error ?? 'The house is not answering.';
    updates.set(d);
    setGoing({ running: d.running, ready: d.waiting ? d.newest : null, building: d.now?.state === 'building' ? d.now.to : null });
    return null;
  } catch {
    return 'The house is not answering.';
  }
}

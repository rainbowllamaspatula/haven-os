/** What the setup screens share: where the house has got to, and asking it things. */
import { api } from '../api';

export type Ask = { id: string; keys: string[]; rooms: string[]; extra?: 'memory' | 'voice'; done: boolean; later: boolean };
export type At = 'password' | 'rooms' | 'brain' | 'keys' | 'notion' | 'names';
export type Where = {
  setup_required?: boolean;
  owner?: boolean;
  /** Until there's a database. After that the house doesn't say. */
  database?: 'none' | 'made' | 'shut';
  at?: At;
  password?: boolean;
  rooms?: string[] | null;
  extras?: string[];
  /** The companion has something to think with. */
  thinks?: boolean;
  asks?: Ask[];
  voice?: boolean;
};
export type Answer = Where & { ok: boolean; error?: string; detail?: string };

/** Asks the house. Anything that goes wrong comes back as words, never as a throw. */
export async function ask<T = Where & { detail?: string }>(path: string, body?: unknown): Promise<T & { ok: boolean; error?: string }> {
  try {
    const res = await api(`/setup/${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return (await res.json()) as T & { ok: boolean; error?: string };
  } catch {
    return { ok: false, error: "Couldn't reach your house. Check you're online, then try again." } as T & { ok: boolean; error?: string };
  }
}

/** What to say when the house only said no. */
export const NO_WORDS = "That didn't work. Nothing is lost: try again in a moment.";

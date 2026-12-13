/**
 * Per-install identity, client half (Haven fork, 19 Jul 2026).
 *
 * Who lives in this house: the names every label, placeholder and aria used to
 * hardcode. Fetched once at boot from GET /api/identity, cached in
 * localStorage (the Décor last-good pattern, keptIdentity.ts) so a reload paints
 * with the right names before the fetch lands, and provided to every room via
 * context.
 */

import { createContext, useContext } from 'react';
import { api } from './api';
import { NEUTRAL_IDENTITY, keepIdentity, type Identity } from './keptIdentity';

export { storedIdentity, type Identity } from './keptIdentity';

/** Fetch the live profile; null on failure (caller keeps what it has). */
export async function fetchIdentity(): Promise<Identity | null> {
  try {
    const res = await api('/identity');
    if (!res.ok) return null;
    const data = (await res.json()) as { ok: boolean; identity?: Identity };
    if (!data.ok || !data.identity) return null;
    keepIdentity(data.identity);
    return data.identity;
  } catch {
    return null;
  }
}

/** Fired (on window) after the Fuse Box saves the profile, so the app
 * re-fetches and every label follows without a reload — the Décor pattern. */
export const IDENTITY_CHANGED_EVENT = 'vale-identity-changed';

export const IdentityContext = createContext<Identity>(NEUTRAL_IDENTITY);

/** The house's names, anywhere in the tree. */
export function useIdentity(): Identity {
  return useContext(IdentityContext);
}

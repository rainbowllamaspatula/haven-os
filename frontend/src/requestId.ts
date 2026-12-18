/**
 * Request ids: the app's half (audit improvement 4, Wave 3, 6 Dec 2026).
 * The Worker's half, and the full story, is backend/src/request-ids.ts.
 *
 * A write can reach the house and its answer be lost on the way back. If the
 * app then sends it again with the SAME id, the Worker hands back the first
 * answer and makes nothing twice. So the id belongs to one thing she asked
 * for, and is reused for every retry of that one thing:
 *
 *   - an automatic retry of a dropped upload (the Dressing Room's sender)
 *   - a second tap on Save after "this may not have saved" (the write hook
 *     keeps the id until the write is known to have worked or been refused)
 *
 * A new thing she asks for gets a new id.
 */

/** A fresh id. A UUID where the browser has one, and something as unguessable where it doesn't. */
export function newRequestId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The address for a write that carries a request id. */
export const withRid = (path: string, rid: string): string => `${path}${path.includes('?') ? '&' : '?'}_rid=${encodeURIComponent(rid)}`;

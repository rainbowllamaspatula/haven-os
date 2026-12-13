// The one fetch wrapper every room calls.
//
// It prepends the API base and, in production, turns a 401 (expired or rotated
// session) into a reload. The Worker gate serves the login page for the reloaded
// document request, so logging in lands straight back in the app — instead of the
// zombie-PWA state where tiles show last-good forever after a session lapses.
//
// Dev runs the sandbox open (no auth), so the reload is production-only — and
// harmless even if it never fires there.
//
// The reload is capped at once a minute. If a reload ever fails to reach the
// login page, the app that boots again will get another 401 straight away, and
// an uncapped reload turns that into a loop that never stops (audit 3.1). One
// try a minute is enough to recover and can't spin.

const API_URL = import.meta.env.VITE_API_URL;

const RELOAD_STAMP_KEY = 'vale:401-reload-at';
const RELOAD_MIN_GAP_MS = 60_000;

// True when a 401 reload already happened within the last minute. The stamp
// lives in sessionStorage because it has to survive the reload itself; several
// rooms hitting 401 in the same tick also collapse into the one reload.
function reloadedRecently(now: number): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_STAMP_KEY));
    return Number.isFinite(last) && last > 0 && now - last < RELOAD_MIN_GAP_MS;
  } catch {
    return false; // no storage: can't know, so let the reload try
  }
}

function reloadForLogin(): void {
  const now = Date.now();
  if (reloadedRecently(now)) return;
  try {
    sessionStorage.setItem(RELOAD_STAMP_KEY, String(now));
  } catch {
    /* no storage: reload anyway — reaching the login page matters more than the cap */
  }
  location.reload();
}

export async function api(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(`${API_URL}${path}`, init);
  if (res.status === 401 && import.meta.env.PROD) {
    // Session gone. Reload → the gate serves the login page.
    reloadForLogin();
  }
  return res;
}

// The full URL for an API path — for elements that load a resource directly
// (the voice-note <audio> src) rather than fetching through api(). Same-origin
// in production, so the session cookie rides along exactly as it does for
// fetch; the 401-reload treatment doesn't apply (a media element can't reload
// the app, it just fails quietly and the next real api() call handles it).
export function apiUrl(path: string): string {
  return `${API_URL}${path}`;
}

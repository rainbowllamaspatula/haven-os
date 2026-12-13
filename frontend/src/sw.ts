/// <reference lib="webworker" />
/**
 * Service worker (built by vite-plugin-pwa, injectManifest).
 *
 * The caching boundary, in one place (see AGENTS.md — non-negotiable):
 *
 *   - Static shell (hashed JS/CSS, fonts, SVGs, index.html) → precached,
 *     served cache-first by workbox-precaching.
 *   - `/api/*` → network-only, never cached. Live chat and history must
 *     always hit the Worker; a cached API response is a bug.
 *   - Navigations → network-only too, so the Worker's auth gate decides
 *     what a fresh session sees (login page vs app). The precached shell
 *     is used ONLY as the offline fallback. The login page and any
 *     Set-Cookie response therefore never enter a cache: NetworkOnly
 *     strategies store nothing.
 *
 * Versioning: Workbox revisions every precache entry per build and
 * cleanupOutdatedCaches() drops old caches on activate. skipWaiting +
 * clientsClaim mean a fresh deploy takes over on the next load — and since
 * navigations always come from the network, the next reload IS the new build.
 */
import { clientsClaim } from 'workbox-core'
import { precacheAndRoute, cleanupOutdatedCaches, matchPrecache, addPlugins } from 'workbox-precaching'
import { registerRoute, NavigationRoute, setCatchHandler } from 'workbox-routing'
import { NetworkOnly } from 'workbox-strategies'
import { listenForRooms } from './swRooms'

declare let self: ServiceWorkerGlobalScope

self.skipWaiting()
clientsClaim()

cleanupOutdatedCaches()

// Never precache HTML under a non-HTML URL. Hashed assets carry revision
// null, so whatever lands under their URL is trusted forever — and once, mid
// deploy, the SPA fallback answered a stylesheet request with index.html: the
// app rendered unstyled on every normal load until a hard refresh (30 Sept
// 2026). Refusing the entry fails this install; the next load retries clean.
const isHtmlImpostor = (url: string, res: Response) =>
  !/(\.html|\/)$/.test(new URL(url).pathname) && (res.headers.get('Content-Type') ?? '').includes('text/html')

// Same lesson, for fonts (2 Dec 2026): a stored woff2 that isn't a woff2
// (empty, cut short, or some other body under the font's URL) left Jay's
// Noticeboard note in the serif fallback on every normal load until a hard
// refresh, which skips this worker. A real woff2 starts with the bytes
// "wOF2"; anything else is refused on the way in and skipped on the way out.
const isWoff2 = (url: string) => new URL(url).pathname.endsWith('.woff2')
async function isBrokenFont(url: string, res: Response): Promise<boolean> {
  if (!isWoff2(url)) return false
  try {
    const head = new Uint8Array(await res.clone().arrayBuffer(), 0, 4)
    return String.fromCharCode(...head) !== 'wOF2'
  } catch {
    return true
  }
}
const isBadEntry = async (url: string, res: Response) => isHtmlImpostor(url, res) || (await isBrokenFont(url, res))

addPlugins([
  {
    cacheWillUpdate: async ({ request, response }) => ((await isBadEntry(request.url, response)) ? null : response),
    // …and never SERVE one already stored: skipping it falls through to the
    // network, so a poisoned device heals on its very next load.
    cachedResponseWillBeUsed: async ({ request, cachedResponse }) =>
      cachedResponse && (await isBadEntry(request.url, cachedResponse)) ? null : cachedResponse,
  },
])

// Route order is the caching boundary. Workbox answers a request with the FIRST
// route that matches, in the order registered — and the precache route below
// matches `/` (it maps it to the precached index.html). So the two network-only
// routes are registered ahead of it; registered after, the cached shell answered
// every visit to `/` before the Worker's gate was ever asked, and a lapsed
// session could never reach the login page (audit 3.1, 10 Nov 2026).

// The API is live or it is nothing. Never cached.
registerRoute(({ url }) => url.pathname.startsWith('/api/'), new NetworkOnly())

// Navigations go to the network so the auth gate decides what a visit sees, and
// a fresh deploy is the very next load. Offline, the catch handler below serves
// the precached shell.
registerRoute(new NavigationRoute(new NetworkOnly()))

precacheAndRoute(self.__WB_MANIFEST)

// Heal a cache poisoned before the guards existed: drop any precached asset
// whose stored body is HTML, or a font that isn't a font. The precache route
// then falls through to the network (which answers a missing asset with a
// real 404, never HTML).
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (!name.includes('precache')) continue
        const cache = await caches.open(name)
        for (const req of await cache.keys()) {
          const res = await cache.match(req)
          if (res && (await isBadEntry(req.url, res))) await cache.delete(req)
        }
      }
    })(),
  )
})

// Offline fallback: only for navigations, only the precached shell. The app
// itself renders the offline state — no fabricated replies.
setCatchHandler(async ({ request }) => {
  if (request.mode === 'navigate') {
    const shell = await matchPrecache('/index.html')
    if (shell) return shell
  }
  return Response.error()
})

// What this house's rooms do in the background, if any of them do (push, say).
listenForRooms(self)

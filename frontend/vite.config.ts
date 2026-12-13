import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// The Fuse Box is desktop-only and never needed offline, so its file is left out
// of what the phone keeps (globIgnores, below, by name). That only holds while
// its code stays in that one file, so the build stops if any of it has been
// pulled in with the rest of the app.
function fuseBoxStaysApart(): Plugin {
  return {
    name: 'fuse-box-stays-apart',
    apply: 'build',
    generateBundle(_options, bundle) {
      const chunks = Object.values(bundle).filter((c) => c.type === 'chunk')
      const strays = chunks.filter((c) => !/(^|\/)FuseBox-/.test(c.fileName) && c.moduleIds.some((id) => /\/src\/(FuseBox\.tsx|fusebox\/)/.test(id.replaceAll('\\', '/'))))
      if (!chunks.some((c) => /(^|\/)FuseBox-/.test(c.fileName))) this.error('The Fuse Box has no file of its own: is it imported at the top somewhere?')
      if (strays.length) this.error(`Fuse Box code has ended up in ${strays.map((c) => c.fileName).join(', ')}, which the phone keeps.`)
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  // The room manifest's facts are shared with the Worker (../shared). The dev
  // server serves nothing else from outside this folder.
  server: { fs: { allow: ['.', '../shared'] } },
  plugins: [
    react(),
    fuseBoxStaysApart(),
    VitePWA({
      // injectManifest (not generateSW): the service worker is ours
      // (src/sw.ts), built on Workbox modules. We need navigations to be
      // network-only so the Worker's auth gate always decides what a fresh
      // session sees — generateSW's navigateFallback would serve the cached
      // shell cache-first and skip straight past the login page.
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      // Registration is done by hand in main.tsx (production-only).
      injectRegister: false,
      // Launcher PNGs are not part of the shell cache — the OS fetches them
      // at install time. Without this the plugin precaches all manifest icons.
      includeManifestIcons: false,
      injectManifest: {
        // Precache the app shell: built HTML/JS/CSS, woff2 fonts (Fraunces,
        // Inter, JetBrains Mono, Tabler icons) and the small SVGs. The
        // launcher PNGs are deliberately not precached — the OS fetches
        // those at install time; they'd bloat the shell cache for nothing.
        globPatterns: ['**/*.{js,css,html,woff2,svg}'],
        // The Fuse Box is desktop-only, and never needed offline.
        globIgnores: ['**/FuseBox-*.js'],
      },
      manifest: {
        // Neutral names : the Worker rewrites name/short_name from
        // the Identity circuit at serve time, so each house's launcher says its
        // own name with no deploy. The description stays neutral by design.
        name: 'Haven OS',
        short_name: 'Haven OS',
        description: 'A private home.',
        id: '/',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        // NEUTRAL default values (the Décor circuit): the manifest is baked
        // at build time, so these are deploy-bound — a themed install's
        // splash/status wear these until the next deploy. Listed honestly in
        // the Décor circuit's panel notes.
        theme_color: '#12100E',
        background_color: '#1E1A16',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
    }),
  ],
})

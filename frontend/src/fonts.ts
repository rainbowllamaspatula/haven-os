// The fonts, bundled locally so the offline shell renders with no
// network. Latin subsets only — covers English and German. This is the Décor
// circuit's CURATED font list (backend/src/look.ts): every family a theme may pick must be bundled
// here (a Google Fonts link would punch a hole in the CDN-free shell).
// Newsreader / IBM Plex Sans / IBM Plex Mono are Lantern, the shipped
// default. Atkinson Hyperlegible ships 400/700 only — the browser
// synthesises the app's 500/600 weights, which is acceptable for a
// hyperlegibility-first face.
import '@fontsource/newsreader/latin-400.css'
import '@fontsource/newsreader/latin-500.css'
import '@fontsource/newsreader/latin-600.css'
import '@fontsource/ibm-plex-sans/latin-400.css'
import '@fontsource/ibm-plex-sans/latin-500.css'
import '@fontsource/ibm-plex-sans/latin-600.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import '@fontsource/ibm-plex-mono/latin-500.css'
import '@fontsource/fraunces/latin-400.css'
import '@fontsource/fraunces/latin-500.css'
import '@fontsource/fraunces/latin-600.css'
import '@fontsource/inter/latin-400.css'
import '@fontsource/inter/latin-500.css'
import '@fontsource/inter/latin-600.css'
import '@fontsource/jetbrains-mono/latin-400.css'
import '@fontsource/jetbrains-mono/latin-500.css'
import '@fontsource/atkinson-hyperlegible/latin-400.css'
import '@fontsource/atkinson-hyperlegible/latin-700.css'

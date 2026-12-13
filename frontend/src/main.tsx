import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import './fonts.ts'
import '@tabler/icons-webfont/dist/tabler-icons.min.css'

import './look.css'
import './index.css'
import './this-house.ts' // after index.css, before the rooms' styles
import App from './App.tsx'

// Register the service worker in production builds only, and never on
// localhost — mirrors the backend's production-only auth model, so the local
// sandbox (vite dev or wrangler dev) stays service-worker-free.
if (
  import.meta.env.PROD &&
  !['localhost', '127.0.0.1'].includes(location.hostname)
) {
  import('virtual:pwa-register').then(({ registerSW }) => {
    registerSW({ immediate: true })
  })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

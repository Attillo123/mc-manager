import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Both preview modes keep API requests on the page origin. Unmigrated Vue
// routes use a second Vite server locally; Nginx serves both built apps.
const proxy = {
  '/api': { ws: true, target: process.env.API_PROXY_TARGET || 'http://127.0.0.1:8000' },
  '^/(?!react(?:/|$)|api(?:/|$)).*': { target: 'http://127.0.0.1:5173' },
}
export default defineConfig({
  base: '/react/', plugins: [react()],
  server: { host: '127.0.0.1', port: 5174, strictPort: true, proxy,
    fs: { allow: ['.', '../shared/item-core', '../frontend/src/styles.css', '../backend/app/data/minecraft/26.3/items.json'] },
  },
  preview: { host: '127.0.0.1', port: 4174, strictPort: true, proxy },
})

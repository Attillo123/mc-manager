import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: './e2e', fullyParallel: false, workers: 1,
  use: { baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:4174', headless: true, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: process.env.E2E_BASE_URL ? undefined : [
    { command: 'python scripts/e2e_backend.py', url: 'http://127.0.0.1:18001/api/v1/health', reuseExistingServer: false },
    { command: 'npm --prefix ../frontend run dev -- --host 127.0.0.1', url: 'http://127.0.0.1:5173', reuseExistingServer: false, env: { VITE_API_BASE_URL: '/api/v1' } },
    { command: 'npm run preview', url: 'http://127.0.0.1:4174/react/', reuseExistingServer: false, env: { API_PROXY_TARGET: 'http://127.0.0.1:18001' } },
  ],
})

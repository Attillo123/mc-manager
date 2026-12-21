import { test, expect } from '@playwright/test'
import { createHmac } from 'node:crypto'

async function signIn(page: import('@playwright/test').Page, role: 'admin' | 'viewer') {
  await page.getByLabel('用户名', { exact: true }).fill(`preview-${role}`)
  await page.getByLabel('密码', { exact: true }).fill('preview-only-password')
  await page.getByRole('button', { name: '登录', exact: true }).click()
}
test('React dashboard summarizes current data and links migrated pages to React', async ({ page }) => {
  await page.goto('/react/dashboard')
  await expect(page).toHaveURL(/\/react\/login\?redirect=.*dashboard/)
  await signIn(page, 'viewer')

  await expect(page.getByRole('heading', { name: '仪表盘', exact: true, level: 1 })).toBeVisible()
  await expect(page.getByRole('heading', { name: /世界已就绪。 \d+ 台服务器在线。/ })).toBeVisible()
  await expect(page.getByText('当前管理 2 台实例。状态、玩家与世界数据都在这里。')).toBeVisible()
  await expect(page.getByRole('link', { name: /查看服务器/ })).toHaveAttribute('href', '/react/servers')
  await expect(page.getByRole('link', { name: /玩家管理/ })).toHaveAttribute('href', '/react/players?server=2')
  await expect(page.getByRole('link', { name: /世界备份/ })).toHaveAttribute('href', '/react/backups?server=2')
  await expect(page.getByRole('link', { name: '管理节点' })).toHaveAttribute('href', '/react/nodes')
})

for (const role of ['admin', 'viewer'] as const) {
  test(`${role}: real Cookie login, deep link, refresh, Vue sharing and logout`, async ({ page, context }) => {
    const detailCalls: string[] = []
    page.on('request', request => { if (/\/api\/v1\/servers\/1(?:\/status)?$/.test(request.url())) detailCalls.push(request.url()) })
    await page.goto('/react/servers/1')
    await expect(page).toHaveURL(/\/react\/login\?redirect=/)
    await signIn(page, role)
    await expect(page.getByRole('heading', { name: 'Fixture survival' })).toBeVisible()
    await expect(page.getByText('0 / 20', { exact: true })).toBeVisible()
    await expect(page.locator('dd').filter({ hasText: process.env.SHARED_GAME_CONTRACT === '1' ? '26.3' : '未识别' })).toBeVisible()
    expect(detailCalls).toHaveLength(1)
    await page.getByRole('button', { name: '刷新状态' }).click()
    await expect(page.getByRole('button', { name: '刷新状态' })).toBeEnabled()
    expect(detailCalls).toHaveLength(2)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Fixture survival' })).toBeVisible()
    const cookie = (await context.cookies()).find(cookie => cookie.name === 'mc_manager_session')!
    expect(cookie.httpOnly).toBe(true); expect(cookie.sameSite).toBe('Lax'); expect(cookie.path).toBe('/')
    if (role === 'viewer') {
      const denied = await page.request.post('/api/v1/servers/1/start')
      expect(denied.status()).toBe(403)
    }
    await page.getByRole('link', { name: '返回列表', exact: true }).click()
    await expect(page.getByRole('link', { name: 'Cached offline', exact: true })).toBeVisible()
    await page.getByRole('link', { name: 'Cached offline', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('REMOTE_AUTH_FAILED')
    await expect(page.getByRole('link', { name: '玩家管理' })).toHaveAttribute('href', '/react/players?server=2')
    await page.goto('/react/servers')
    const vue = await context.newPage()
    await vue.goto('/servers')
    await expect(vue.getByRole('heading', { name: '服务器实例' })).toBeVisible()
    await page.getByRole('button', { name: '退出登录' }).click()
    await expect(page).toHaveURL(/\/react\/login/)
    await vue.reload()
    await expect(vue).toHaveURL(/\/login\?redirect=/)
    await signIn(vue, role)
    // Wait for Vue to finish the response that sets the shared Cookie before
    // navigating the other tab. Clicking submit alone does not await login.
    await expect(vue.getByRole('heading', { name: '服务器实例' })).toBeVisible()
    await page.goto('/react/servers')
    await expect(page.getByRole('heading', { name: '全部服务器' })).toBeVisible()
    await vue.getByRole('button', { name: '退出登录' }).click()
    await page.reload()
    await expect(page).toHaveURL(/\/react\/login/)
  })
}
test('expired Cookie redirects a directly opened detail; unsafe redirects stay in React', async ({ page, context }) => {
  // Valid fixture signature: this checks expiry rather than malformed-token rejection.
  const unsigned = [ { alg: 'HS256', typ: 'JWT' }, { sub: 'preview-admin', exp: 1 } ]
    .map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.')
  const signature = createHmac('sha256', 'react-e2e-fixture-secret-key-at-least-32').update(unsigned).digest('base64url')
  await context.addCookies([{ name: 'mc_manager_session', value: `${unsigned}.${signature}`, url: process.env.E2E_BASE_URL || 'http://127.0.0.1:4174', httpOnly: true, sameSite: 'Lax' }])
  const expired = await page.request.get('/api/v1/auth/me')
  expect(expired.status()).toBe(401)
  expect((await expired.json()).message).toBe('登录已失效')
  await page.goto('/react/servers/1')
  await expect(page).toHaveURL(/\/react\/login/)
  await page.goto('/react/login?redirect=//evil.invalid')
  await signIn(page, 'admin')
  await expect(page).toHaveURL(/\/react\/servers$/)
})

test('Nginx serves both histories, static assets and security/cache headers', async ({ page }) => {
  test.skip(!process.env.E2E_BASE_URL, 'Production Nginx contract is exercised in Linux CI')
  const defaultEntry = await page.request.get('/', { maxRedirects: 0 })
  expect(defaultEntry.status()).toBe(302)
  expect(new URL(defaultEntry.headers()['location']!, defaultEntry.url()).pathname).toBe('/react/')
  const loginEntry = await page.request.get('/login?redirect=%2Fservers', { maxRedirects: 0 })
  expect(loginEntry.status()).toBe(302)
  const loginTarget = new URL(loginEntry.headers()['location']!, loginEntry.url())
  expect(loginTarget.pathname).toBe('/react/login')
  expect(loginTarget.searchParams.get('redirect')).toBe('/servers')
  const vueLogin = await page.request.get('/login?legacy=vue', { maxRedirects: 0 })
  expect(vueLogin.status()).toBe(200)
  expect(await vueLogin.text()).toContain('/assets/')
  const redirect = await page.request.get('/react', { maxRedirects: 0 })
  expect(redirect.status()).toBe(308)
  expect(redirect.headers().location).toBe('/react/')
  const forwarded = await page.request.get('/react', { maxRedirects: 0, headers: { 'X-Forwarded-Proto': 'https' } })
  expect(forwarded.headers().location).toBe('/react/')
  for (const path of ['/react/servers/1', '/servers/1']) {
    const response = await page.request.get(path)
    expect(response.status()).toBe(200)
    expect(response.headers()['cache-control']).toContain('no-cache')
    expect(response.headers()['x-content-type-options']).toBe('nosniff')
    expect(response.headers()['referrer-policy']).toBe('same-origin')
    expect(response.headers()['content-security-policy']).toContain("frame-ancestors 'none'")
    const html = await response.text()
    const assets = [...html.matchAll(/(?:src|href)="([^\"]+\.(?:js|css))"/g)].map(match => match[1])
    expect(assets.length).toBeGreaterThan(0)
    for (const asset of assets) {
      const resource = await page.request.get(asset)
      expect(resource.status()).toBe(200)
      expect(resource.headers()['cache-control']).toContain('max-age=31536000')
      expect(resource.headers()['x-content-type-options']).toBe('nosniff')
    }
  }
  expect((await page.request.get('/react/assets/missing.js')).status()).toBe(404)
  expect((await page.request.get('/assets/missing.js')).status()).toBe(404)
  const anonymous = await page.request.get('/api/v1/auth/me')
  expect(anonymous.status()).toBe(401)
  expect(anonymous.headers()['cache-control']).toBe('no-store')
  expect((await anonymous.json()).request_id).toBe(anonymous.headers()['x-request-id'])
})

test('mobile navigation opens, closes and preserves the React server selection', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/react/servers/1')
  await signIn(page, 'viewer')
  await expect(page.getByRole('heading', { name: 'Fixture survival' })).toBeVisible()
  const menu = page.getByRole('button', { name: '打开导航' })
  await menu.click()
  await expect(menu).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('link', { name: '玩家', exact: true })).toHaveAttribute('href', '/react/players?server=1')
  await expect(page.getByRole('link', { name: '物品图鉴 / Buff', exact: true })).toHaveAttribute('href', '/react/catalog?server=1')
  await page.getByRole('button', { name: '关闭导航' }).click({ position: { x: 350, y: 100 } })
  await expect(menu).toHaveAttribute('aria-expanded', 'false')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

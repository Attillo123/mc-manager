import { test, expect } from '@playwright/test'

async function signIn(page: import('@playwright/test').Page, role: 'admin' | 'viewer') {
  await page.getByLabel('用户名', { exact: true }).fill(`preview-${role}`)
  await page.getByLabel('密码', { exact: true }).fill('preview-only-password')
  await page.getByRole('button', { name: '登录', exact: true }).click()
}
for (const role of ['admin', 'viewer'] as const) {
  test(`${role}: real Cookie login, deep link, refresh, Vue sharing and logout`, async ({ page, context }) => {
    const detailCalls: string[] = []
    page.on('request', request => { if (/\/api\/v1\/servers\/1(?:\/status)?$/.test(request.url())) detailCalls.push(request.url()) })
    await page.goto('/react/servers/1')
    await expect(page).toHaveURL(/\/react\/login\?redirect=/)
    await signIn(page, role)
    await expect(page.getByRole('heading', { name: 'Fixture survival' })).toBeVisible()
    await expect(page.getByText('0 / 20', { exact: true })).toBeVisible()
    await expect(page.locator('dd').filter({ hasText: '未识别' })).toBeVisible()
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
    await page.getByRole('link', { name: '返回 Vue 详情 / 管理操作' }).click()
    await expect(page).toHaveURL(/\/servers\/2$/)
    await expect(page.getByRole('heading', { name: 'Cached offline' })).toBeVisible()
    await page.goto('/react/servers')
    const vue = await context.newPage()
    await vue.goto('/servers')
    await expect(vue.getByRole('heading', { name: '服务器实例' })).toBeVisible()
    await page.getByRole('button', { name: '退出登录' }).click()
    await expect(page).toHaveURL(/\/react\/login/)
    await vue.reload()
    await expect(vue).toHaveURL(/\/login\?redirect=/)
    await signIn(vue, role)
    await page.goto('/react/servers')
    await expect(page.getByRole('heading', { name: '服务器实例' })).toBeVisible()
    await vue.getByRole('button', { name: '退出登录' }).click()
    await page.reload()
    await expect(page).toHaveURL(/\/react\/login/)
  })
}
test('expired Cookie redirects a directly opened detail; unsafe redirects stay in React', async ({ page, context }) => {
  // Fixed expired JWT is intentionally unsigned/invalid as well; real backend
  // expiry verification is separately covered by its security tests.
  await context.addCookies([{ name: 'mc_manager_session', value: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJwcmV2aWV3LWFkbWluIiwiZXhwIjoxfQ.invalid', url: process.env.E2E_BASE_URL || 'http://127.0.0.1:4174', httpOnly: true, sameSite: 'Lax' }])
  await page.goto('/react/servers/1')
  await expect(page).toHaveURL(/\/react\/login/)
  await page.goto('/react/login?redirect=//evil.invalid')
  await signIn(page, 'admin')
  await expect(page).toHaveURL(/\/react\/servers$/)
})

import { test, expect } from '@playwright/test'

test('Vue and React lifecycle pages expose the original controls in the enabled and rolled back modes', async ({ page, context }) => {
  test.skip(process.env.LIFECYCLE_CONTRACT !== '1', 'Only the isolated lifecycle PostgreSQL/Panel fixture can execute commands')
  await page.goto('/servers/1')
  await expect(page).toHaveURL(/\/login/)
  await page.getByLabel('用户名', { exact: true }).fill('preview-admin')
  await page.getByLabel('密码', { exact: true }).fill('preview-only-password')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Fixture survival', exact: true })).toBeVisible()
  const calls: string[] = []
  page.on('request', request => { if (request.method() === 'POST' && /\/api\/v1\/servers\/1\/(start|stop|restart|save)$/.test(request.url())) calls.push(request.url()) })
  page.once('dialog', dialog => dialog.dismiss())
  await page.getByRole('button', { name: '启动', exact: true }).click()
  expect(calls).toHaveLength(0)
  for (const [button, action, message] of [
    ['启动', 'start', '启动请求已发送'], ['停止', 'stop', '停止请求已发送'], ['重启', 'restart', '重启请求已发送'], ['保存世界', 'save', '命令已发送'],
  ]) {
    const before = calls.length
    page.once('dialog', dialog => dialog.accept())
    const response = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith(`/api/v1/servers/1/${action}`))
    await page.getByRole('button', { name: button, exact: true }).click()
    expect((await response).status()).toBe(200)
    await expect(page.getByText(message, { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: button, exact: true })).toBeEnabled()
    expect(calls).toHaveLength(before + 1)
  }
  const react = await context.newPage()
  await react.goto('/react/servers/1')
  await expect(react.getByRole('heading', { name: 'Fixture survival', exact: true })).toBeVisible()
  for (const button of ['启动', '停止', '重启', '保存世界']) {
    await expect(react.getByRole('button', { name: button, exact: true })).toBeVisible()
  }
})

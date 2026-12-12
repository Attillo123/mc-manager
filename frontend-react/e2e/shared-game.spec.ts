import { test, expect } from '@playwright/test'
import { writeFile } from 'node:fs/promises'

async function setPanelState(state: Record<string, boolean | string>) {
  await writeFile(process.env.PILOT_TEST_CONTROL!, JSON.stringify(state))
}

test('Vue consumes shared roster, whitelist configuration and exact world rules', async ({ page }) => {
  test.skip(process.env.SHARED_GAME_CONTRACT !== '1', 'Only isolated Panel may receive queries')
  await setPanelState({ shared_queries: true, reported_version: '26.3' })
  await page.goto('/gamerules?server=1')
  await page.getByLabel('用户名',{exact:true}).fill('preview-admin')
  await page.getByLabel('密码',{exact:true}).fill('preview-only-password')
  await page.getByRole('button',{name:'登录',exact:true}).click()
  await expect(page.getByRole('heading',{name:'世界规则',exact:true,level:2})).toBeVisible()
  await expect(page.getByText(/服务器版本：26.3/)).toBeVisible()
  await page.getByRole('button',{name:'查询当前值',exact:true}).click()
  await expect(page.getByRole('button',{name:'确认保存规则',exact:true})).toBeEnabled()
  page.once('dialog', dialog => dialog.accept())
  const rule = page.waitForResponse(response => response.request().method() === 'PUT' && response.url().includes('/gamerules/'))
  await page.getByRole('button',{name:'确认保存规则',exact:true}).click()
  expect((await rule).status()).toBe(200)
  await page.goto('/whitelist?server=1')
  await expect(page.getByRole('heading',{name:'白名单配置：关闭'})).toBeVisible()
  await expect(page.getByText('Steve',{exact:true})).toBeVisible()
  await page.getByLabel('玩家名称',{exact:true}).fill('Alex')
  page.once('dialog', dialog => dialog.accept())
  const member = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/whitelist/players'))
  await page.getByRole('button',{name:'添加成员',exact:true}).click()
  expect((await member).status()).toBe(200)
  await page.goto('/players?server=1')
  await expect(page.getByText('Steve',{exact:true}).first()).toBeVisible()
})

test('React consumes shared backup capability, creates one idempotent task and reads its result', async ({ page }) => {
  test.skip(process.env.BACKUPS_CONTRACT !== '1', 'Only isolated Panel may receive backup tasks')
  await setPanelState({ backup_stopped: true, lifecycle_state: true })
  await page.goto('/react/backups?server=1')
  await page.getByLabel('用户名', { exact: true }).fill('preview-admin')
  await page.getByLabel('密码', { exact: true }).fill('preview-only-password')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('heading', { name: '备份', exact: true, level: 2 })).toBeVisible()
  await expect(page.getByText('world', { exact: true })).toBeVisible()
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: '创建备份', exact: true }).click()
  await expect(page.getByText('MCSManager 已确认 ZIP 压缩完成，文件保存在远端实例根目录。').first()).toBeVisible({ timeout: 20_000 })
})

test('Vue reads the React-created backup job from the shared task API', async ({ page }) => {
  test.skip(process.env.BACKUPS_CONTRACT !== '1', 'Only isolated Panel may receive backup tasks')
  await setPanelState({ backup_stopped: true, lifecycle_state: true })
  await page.goto('/backups?server=1')
  await page.getByLabel('用户名', { exact: true }).fill('preview-admin')
  await page.getByLabel('密码', { exact: true }).fill('preview-only-password')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('heading', { name: '备份', exact: true, level: 2 })).toBeVisible()
  await expect(page.getByText('MCSManager 已确认 ZIP 压缩完成，文件保存在远端实例根目录。').first()).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('/mc-manager-backup-', { exact: false }).first()).toBeVisible()
})

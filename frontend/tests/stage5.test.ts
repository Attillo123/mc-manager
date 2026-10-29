import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { AxiosError } from 'axios'
import GamerulesView from '../src/views/GamerulesView.vue'
import WhitelistView from '../src/views/WhitelistView.vue'
import BackupsView from '../src/views/BackupsView.vue'
import * as api from '../src/services/api'
import * as stage5 from '../src/services/stage5'
import { selectValue } from './select'

vi.mock('../src/services/api', async importOriginal => ({
  ...await importOriginal<typeof import('../src/services/api')>(), getCurrentUser: vi.fn(), listServers: vi.fn(),
}))
vi.mock('../src/services/stage5', () => ({ getRules: vi.fn(), getRule: vi.fn(), setRule: vi.fn(), getWhitelist: vi.fn(), changeWhitelist: vi.fn(), getBackupCapability: vi.fn(), getBackups: vi.fn(), getBackup: vi.fn(), createBackup: vi.fn() }))

const server = { id: 1, node_id: 1, name: 'Survival', remote_daemon_id: 'd', remote_instance_id: 'i', instance_type: null, reported_version: '26.3', last_status: '3' }
const boolean: stage5.RuleDefinition = { name: 'minecraft:keep_inventory', name_zh: '死亡保留物品栏', description: '', type: 'bool', default: false, minimum: null, maximum: null }
const integer: stage5.RuleDefinition = { name: 'minecraft:random_tick_speed', name_zh: '随机刻速度', description: '', type: 'int', default: 3, minimum: 0, maximum: 2147483647 }
const floating: stage5.RuleDefinition = { name: 'test_float_rule', name_zh: '测试浮点规则', description: '', type: 'float', default: 1, minimum: 0, maximum: 10 }
const catalog: stage5.RuleCatalog = { version: '26.3', available: true, rules: [boolean, integer, floating], message: null }
const whitelist: stage5.WhitelistSnapshot = { server_id: 1, enabled: true, status_source: 'server.properties', players: ['Steve'], members_refreshed: true, members_source: 'console', message: null }
const capability: stage5.BackupCapability = { available: true, state: 'available', message: '文件接口可访问', directories: ['world', 'world_nether'], suggested_directory: 'world' }
const job: stage5.BackupJob = { id: '11223344-1122-4111-8111-112233445566', server_id: 1, status: 'queued', archive: '/archive.zip', directories: ['world'], message: '备份任务已创建', created_at: '2026-10-27T12:00:00Z', finished_at: null }
const sent = { success: true, command: 'test', message: '命令已发送，请刷新确认', output: null }
let wrapper: VueWrapper

beforeEach(() => {
  vi.mocked(api.getCurrentUser).mockResolvedValue({ id: 1, username: 'admin', role: 'admin', is_active: true })
  vi.mocked(api.listServers).mockResolvedValue([server, { ...server, id: 2, name: 'Creative' }])
  vi.mocked(stage5.getRules).mockResolvedValue(catalog)
  vi.mocked(stage5.getRule).mockResolvedValue({ name: boolean.name, value: false, refreshed: true, message: null })
  vi.mocked(stage5.setRule).mockResolvedValue(sent)
  vi.mocked(stage5.getWhitelist).mockResolvedValue(whitelist)
  vi.mocked(stage5.changeWhitelist).mockResolvedValue(sent)
  vi.mocked(stage5.getBackupCapability).mockResolvedValue(capability)
  vi.mocked(stage5.getBackups).mockResolvedValue([])
  vi.mocked(stage5.getBackup).mockResolvedValue({ ...job, status: 'succeeded', message: 'MCSManager 已确认完成' })
  vi.mocked(stage5.createBackup).mockResolvedValue(job)
  vi.spyOn(window, 'confirm').mockReturnValue(true)
})
afterEach(() => { wrapper?.unmount(); vi.useRealTimers() })

async function open(view: typeof GamerulesView | typeof WhitelistView | typeof BackupsView) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }] })
  await router.push('/stage5?server=1')
  await router.isReady()
  wrapper = mount(view, { global: { plugins: [router] } })
  await flushPromises()
}
async function click(text: string) {
  const button = wrapper.findAll('button').find(row => row.text() === text)
  expect(button, `missing button ${text}`).toBeDefined()
  await button!.trigger('click')
  await flushPromises()
}
function viewer() {
  vi.mocked(api.getCurrentUser).mockResolvedValue({ id: 2, username: 'viewer', role: 'viewer', is_active: true })
}

describe('世界规则', () => {
  it('默认值不会冒充当前值；查询后使用布尔开关编辑并确认规则和新值', async () => {
    await open(GamerulesView)
    expect(wrapper.text()).toContain('当前值：未知')
    expect(wrapper.find('button.primary-button').attributes('disabled')).toBeDefined()
    await click('查询当前值')
    expect(wrapper.text()).toContain('当前值：false')
    await wrapper.find('input[role=switch]').setValue(true)
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('新值：true'))
    expect(stage5.setRule).toHaveBeenCalledWith(1, boolean.name, true)
    expect(wrapper.text()).toContain('当前值：未知')
  })

  it('整数拒绝小数和越界值，浮点规则支持有效小数', async () => {
    await open(GamerulesView)
    await selectValue(wrapper, '.detail-section .app-select', integer.name)
    vi.mocked(stage5.getRule).mockResolvedValue({ name: integer.name, value: 3, refreshed: true, message: null })
    await click('查询当前值')
    await wrapper.find('input[type=number]').setValue(1.5)
    await wrapper.find('form').trigger('submit')
    await wrapper.find('input[type=number]').setValue(-1)
    await wrapper.find('form').trigger('submit')
    expect(stage5.setRule).not.toHaveBeenCalled()
    await selectValue(wrapper, '.detail-section .app-select', floating.name)
    vi.mocked(stage5.getRule).mockResolvedValue({ name: floating.name, value: 1, refreshed: true, message: null })
    await click('查询当前值')
    await wrapper.find('input[type=number]').setValue(1.125)
    await wrapper.find('form').trigger('submit')
    expect(stage5.setRule).toHaveBeenCalledWith(1, floating.name, 1.125)
  })

  it('缺少精确版本数据不显示编辑列表', async () => {
    vi.mocked(stage5.getRules).mockResolvedValue({ version: '26.3', available: false, rules: [], message: '缺少对应版本规则' })
    await open(GamerulesView)
    expect(wrapper.text()).toContain('缺少对应版本规则')
    expect(wrapper.find('form').exists()).toBe(false)
  })

  it('viewer 可查询而没有编辑表单', async () => {
    viewer()
    await open(GamerulesView)
    await click('查询当前值')
    expect(stage5.getRule).toHaveBeenCalledWith(1, boolean.name)
    expect(wrapper.find('form').exists()).toBe(false)
  })

  it('规则切换后丢弃迟到的查询值', async () => {
    let resolve!: (value: stage5.RuleCurrent) => void
    vi.mocked(stage5.getRule).mockReturnValueOnce(new Promise(done => { resolve = done }))
    await open(GamerulesView)
    await click('查询当前值')
    await selectValue(wrapper, '.detail-section .app-select', integer.name)
    resolve({ name: boolean.name, value: true, refreshed: true, message: null })
    await flushPromises()
    expect(wrapper.text()).toContain('当前值：未知')
    expect(wrapper.find('button.primary-button').attributes('disabled')).toBeDefined()
  })
})

describe('白名单', () => {
  it('未知开关和不可用成员不会冒充关闭或空名单', async () => {
    vi.mocked(stage5.getWhitelist).mockResolvedValue({ ...whitelist, enabled: null, players: [], members_refreshed: false, message: '无法读取本次白名单' })
    await open(WhitelistView)
    expect(wrapper.text()).toContain('白名单配置：未知')
    expect(wrapper.text()).toContain('无法读取本次白名单')
    expect(wrapper.text()).not.toContain('本次读取的白名单为空')
  })

  it('viewer 可查看成员但无管理按钮', async () => {
    viewer()
    await open(WhitelistView)
    expect(wrapper.text()).toContain('Steve')
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('开启白名单')
    expect(wrapper.text()).not.toContain('移除成员')
  })

  it('校验名称并支持确认取消，成功发送不乐观修改成员', async () => {
    await open(WhitelistView)
    await wrapper.find('input[pattern]').setValue('@a')
    await wrapper.find('form').trigger('submit')
    expect(stage5.changeWhitelist).not.toHaveBeenCalled()
    await wrapper.find('input[pattern]').setValue('Alex')
    vi.mocked(window.confirm).mockReturnValueOnce(false)
    await wrapper.find('form').trigger('submit')
    expect(stage5.changeWhitelist).not.toHaveBeenCalled()
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(stage5.changeWhitelist).toHaveBeenCalledWith(1, 'add', 'Alex')
    expect(wrapper.text()).toContain('成员名单暂不可用')
  })

  it('切换服务器丢弃迟到的成员名单', async () => {
    let resolve!: (value: stage5.WhitelistSnapshot) => void
    vi.mocked(stage5.getWhitelist).mockReturnValueOnce(new Promise(done => { resolve = done }))
    await open(WhitelistView)
    await selectValue(wrapper, '.server-picker .app-select', '2')
    await flushPromises()
    resolve({ ...whitelist, players: ['OldPlayer'] })
    await flushPromises()
    expect(wrapper.text()).not.toContain('OldPlayer')
    expect(wrapper.text()).toContain('Steve')
    expect(stage5.getWhitelist).toHaveBeenLastCalledWith(2)
  })
})

describe('备份', () => {
  it('不支持的节点不提供触发按钮，viewer 只读状态', async () => {
    vi.mocked(stage5.getBackupCapability).mockResolvedValue({ ...capability, available: false, state: 'unsupported', directories: [], message: '节点不支持备份' })
    await open(BackupsView)
    expect(wrapper.text()).toContain('节点不支持备份')
    expect(wrapper.find('form').exists()).toBe(false)
    wrapper.unmount()
    viewer()
    vi.mocked(stage5.getBackupCapability).mockResolvedValue(capability)
    await open(BackupsView)
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.text()).toContain('只读用户')
  })

  it('备份必须具备停服能力，取消确认不发送', async () => {
    vi.mocked(stage5.getBackupCapability).mockResolvedValue({ ...capability, available: false, state: 'stop_required', message: '请先停止服务器' })
    await open(BackupsView)
    expect(wrapper.find('button.primary-button').attributes('disabled')).toBeDefined()
    wrapper.unmount()
    vi.mocked(stage5.getBackupCapability).mockResolvedValue(capability)
    await open(BackupsView)
    vi.mocked(window.confirm).mockReturnValueOnce(false)
    await wrapper.find('form').trigger('submit')
    expect(stage5.createBackup).not.toHaveBeenCalled()
  })

  it('后台任务轮询完成且不会再次触发备份', async () => {
    await open(BackupsView)
    vi.useFakeTimers()
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(stage5.createBackup).toHaveBeenCalledWith(1, expect.stringMatching(/^[0-9a-f-]{36}$/), ['world'])
    expect(wrapper.text()).toContain('等待执行')
    await vi.advanceTimersByTimeAsync(3100)
    await flushPromises()
    expect(wrapper.text()).toContain('已完成')
    expect(stage5.createBackup).toHaveBeenCalledTimes(1)
    expect(stage5.getBackup).toHaveBeenCalledWith(1, job.id)
  })

  it('提交中阻止重复，网络中断后重试使用同一个请求 ID', async () => {
    let reject!: (error: unknown) => void
    vi.mocked(stage5.createBackup).mockReturnValueOnce(new Promise((_, fail) => { reject = fail }))
    await open(BackupsView)
    await wrapper.find('form').trigger('submit')
    await wrapper.find('form').trigger('submit')
    expect(stage5.createBackup).toHaveBeenCalledTimes(1)
    const requestId = vi.mocked(stage5.createBackup).mock.calls[0]![1]
    reject(new AxiosError('network', 'ERR_NETWORK'))
    await flushPromises()
    expect(wrapper.find('[role=alert]').text()).toContain('同一请求 ID')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(stage5.createBackup).toHaveBeenLastCalledWith(1, requestId, ['world'])
  })

  it('状态未知不会显示成功；切换服务器清理任务轮询', async () => {
    vi.mocked(stage5.getBackups).mockResolvedValueOnce([{ ...job, status: 'unknown', message: '结果未知，请核对归档' }]).mockResolvedValue([])
    await open(BackupsView)
    expect(wrapper.text()).toContain('结果未知，请核对归档')
    expect(wrapper.text()).not.toContain('已完成')
    await selectValue(wrapper, '.server-picker .app-select', '2')
    await flushPromises()
    expect(wrapper.text()).not.toContain('/archive.zip')
    expect(stage5.getBackupCapability).toHaveBeenLastCalledWith(2)
  })
})

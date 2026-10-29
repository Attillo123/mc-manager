import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { AxiosError } from 'axios'
import PlayersView from '../src/views/PlayersView.vue'
import ToolsView from '../src/views/ToolsView.vue'
import * as api from '../src/services/api'
import { selectValue } from './select'

vi.mock('../src/services/api', async importOriginal => ({
  ...await importOriginal<typeof import('../src/services/api')>(),
  getCurrentUser: vi.fn(), listServers: vi.fn(), getPlayers: vi.fn(), getToolOptions: vi.fn(), runPlayerAction: vi.fn(), runTool: vi.fn(),
}))

const server = { id: 1, node_id: 1, name: 'Test survival', remote_daemon_id: 'd', remote_instance_id: 'i', instance_type: null, reported_version: '26.3', last_status: '3' }
const entry = (id: string) => ({ id: `minecraft:${id}`, name_zh: '', name_en: '', max_level: 255 })
const options: api.ToolOptions = { version: '26.3', available: true, message: null, items: [entry('diamond')], blocks: [entry('stone')], effects: [entry('speed')], structures: [entry('village_plains')], biomes: [entry('plains')], pois: [entry('home')] }
const sent = { success: true, command: 'test command', message: '命令已发送', output: null }
let wrapper: VueWrapper

beforeEach(() => {
  vi.mocked(api.getCurrentUser).mockResolvedValue({ id: 1, username: 'admin', role: 'admin', is_active: true })
  vi.mocked(api.listServers).mockResolvedValue([server, { ...server, id: 2, name: 'Other server' }])
  vi.mocked(api.getPlayers).mockResolvedValue({ server_id: 1, players: [{ name: 'Steve' }], online_count: 1, max_players: 20, refreshed: true, message: null })
  vi.mocked(api.getToolOptions).mockResolvedValue(options)
  vi.mocked(api.runTool).mockResolvedValue(sent)
  vi.mocked(api.runPlayerAction).mockResolvedValue(sent)
  vi.spyOn(window, 'confirm').mockReturnValue(true)
})
afterEach(() => wrapper?.unmount())

async function open(view: typeof PlayersView | typeof ToolsView, path = '/tools?server=1&player=Steve') {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }] })
  await router.push(path)
  await router.isReady()
  wrapper = mount(view, { global: { plugins: [router] } })
  await flushPromises()
  return wrapper
}
async function tab(label: string) {
  await wrapper.findAll('button').find(button => button.text() === label)!.trigger('click')
}

describe('玩家页面', () => {
  it('有效的零人名单显示无人在线，不显示发送失败', async () => {
    vi.mocked(api.getPlayers).mockResolvedValue({ server_id: 1, players: [], online_count: 0, max_players: 20, refreshed: true, message: null })
    await open(PlayersView, '/players?server=1')
    expect(wrapper.text()).toContain('0 / 20')
    expect(wrapper.text()).toContain('本次查询没有在线玩家')
    expect(wrapper.find('[role=alert]').exists()).toBe(false)
  })

  it('viewer 可以读名单，但没有操作表单', async () => {
    vi.mocked(api.getCurrentUser).mockResolvedValue({ id: 2, username: 'viewer', role: 'viewer', is_active: true })
    await open(PlayersView, '/players?server=1')
    expect(wrapper.text()).toContain('Steve')
    expect(wrapper.text()).toContain('只读用户')
    expect(wrapper.find('form').exists()).toBe(false)
    expect(api.runPlayerAction).not.toHaveBeenCalled()
  })

  it('不会把不可用的名单显示成无人在线', async () => {
    vi.mocked(api.getPlayers).mockResolvedValue({ server_id: 1, players: [], online_count: 1, max_players: 20, refreshed: false, message: '尚未获取本次名单' })
    await open(PlayersView, '/players?server=1')
    expect(wrapper.text()).toContain('尚未获取本次名单')
    expect(wrapper.text()).not.toContain('本次查询没有在线玩家')
  })

  it('确认后解除封禁；取消确认不发送', async () => {
    await open(PlayersView, '/players?server=1')
    await wrapper.find('input[pattern]').setValue('Steve')
    await selectValue(wrapper, 'form .app-select', 'pardon')
    vi.mocked(window.confirm).mockReturnValueOnce(false)
    await wrapper.find('form').trigger('submit')
    expect(api.runPlayerAction).not.toHaveBeenCalled()
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(api.runPlayerAction).toHaveBeenCalledWith(1, 'Steve', 'pardon', '')
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('Test survival'))
  })

  it('服务器切换后丢弃上一服务器迟到的名单', async () => {
    let resolveOld!: (value: api.PlayerList) => void
    vi.mocked(api.getPlayers).mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve }))
    await open(PlayersView, '/players?server=1')
    await selectValue(wrapper, '.server-picker .app-select', '2')
    await flushPromises()
    resolveOld({ server_id: 1, players: [{ name: 'OldPlayer' }], online_count: 1, max_players: 20, refreshed: true, message: null })
    await flushPromises()
    expect(wrapper.text()).toContain('Steve')
    expect(wrapper.text()).not.toContain('OldPlayer')
    expect(api.getPlayers).toHaveBeenLastCalledWith(2)
  })
})

describe('工具页面', () => {
  it('在线玩家选项为空时正常提示 0 人并允许手动输入', async () => {
    vi.mocked(api.getPlayers).mockResolvedValue({ server_id: 1, players: [], online_count: 0, max_players: 20, refreshed: true, message: null })
    await open(ToolsView)
    await wrapper.findAll('button').find(button => button.text() === '读取在线玩家选项')!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('本次读取 0 名在线玩家；也可手动输入。')
    expect(wrapper.findAll('datalist option')).toHaveLength(0)
    expect(wrapper.find('input[list]').attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).not.toContain('未确认命令发送成功')
  })

  it('按需读取在线玩家选项，保留手动玩家输入', async () => {
    await open(ToolsView, '/tools?server=1')
    await wrapper.findAll('button').find(button => button.text() === '读取在线玩家选项')!.trigger('click')
    await flushPromises()
    expect(api.getPlayers).toHaveBeenCalledWith(1)
    expect(wrapper.find('datalist option').attributes('value')).toBe('Steve')
    expect(wrapper.find('input[list]').element.value).toBe('')
  })

  it('查询使用选定类型资源，并将坐标和距离整理为结果卡片', async () => {
    vi.mocked(api.runTool).mockResolvedValue({ ...sent, command: 'locate biome minecraft:plains', output: 'The nearest minecraft:plains is at [10, ~, 20] (850 blocks away)' })
    await open(ToolsView)
    await tab('查询')
    await selectValue(wrapper, 'fieldset .app-select', 'biome')
    await selectValue(wrapper, '.resource-select', 'minecraft:plains')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(api.runTool).toHaveBeenCalledWith(1, 'locate', { query_type: 'biome', resource_id: 'minecraft:plains' })
    expect(window.confirm).not.toHaveBeenCalled()
    const coordinates = wrapper.findAll('.locate-coordinates strong').map(element => element.text())
    expect(coordinates).toEqual(['10', '~', '20'])
    expect(wrapper.text()).toContain('由地形决定')
    expect(wrapper.text()).toContain('850 方块')
    expect(wrapper.find('.command-details').attributes('open')).toBeUndefined()
    await wrapper.find('.command-details summary').trigger('click')
    expect(wrapper.find('.command-details').attributes('open')).toBeDefined()
    expect(wrapper.find('.command-details').text()).toContain('The nearest minecraft:plains')
  })

  it('查询未找到目标时保留服务器原始回执，不伪造坐标', async () => {
    vi.mocked(api.runTool).mockResolvedValue({ ...sent, command: 'locate biome minecraft:plains', output: 'Could not find a minecraft:plains within reasonable distance' })
    await open(ToolsView)
    await tab('查询')
    await selectValue(wrapper, 'fieldset .app-select', 'biome')
    await selectValue(wrapper, '.resource-select', 'minecraft:plains')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('.locate-coordinates').exists()).toBe(false)
    expect(wrapper.find('.command-details').text()).toContain('Could not find a minecraft:plains')
  })

  it('使用后端版本选项，拒绝非法数量，发送时不附带版本', async () => {
    await open(ToolsView)
    await selectValue(wrapper, '.resource-select', 'minecraft:diamond')
    await wrapper.find('input[type=number]').setValue(65)
    await wrapper.find('form').trigger('submit')
    expect(api.runTool).not.toHaveBeenCalled()
    await wrapper.find('input[type=number]').setValue(3)
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(api.runTool).toHaveBeenCalledWith(1, 'give', { target_player: 'Steve', item_id: 'minecraft:diamond', count: 3 })
    expect(wrapper.text()).toContain('命令已发送')
  })

  it('校验效果等级和时长，并保留 inf 交给后端转换', async () => {
    await open(ToolsView)
    await tab('Buff 效果')
    await selectValue(wrapper, '.resource-select', 'minecraft:speed')
    await wrapper.find('input[type=number]').setValue(0)
    await wrapper.find('form').trigger('submit')
    expect(api.runTool).not.toHaveBeenCalled()
    await wrapper.find('input[type=number]').setValue(2)
    await wrapper.find('input[placeholder="60 或 inf"]').setValue('0')
    await wrapper.find('form').trigger('submit')
    expect(api.runTool).not.toHaveBeenCalled()
    await wrapper.find('input[placeholder="60 或 inf"]').setValue('inf')
    await wrapper.find('form').trigger('submit')
    expect(api.runTool).toHaveBeenCalledWith(1, 'effect', { target_player: 'Steve', effect_id: 'minecraft:speed', level: 2, duration: 'inf' })
  })

  it('没有版本数据时给予禁用，传送仍可提交且拒绝越界坐标', async () => {
    vi.mocked(api.getToolOptions).mockResolvedValue({ ...options, available: false, items: [], message: '缺少 26.3 版本数据' })
    await open(ToolsView)
    expect(wrapper.text()).toContain('缺少 26.3 版本数据')
    expect(wrapper.find('button.primary-button').attributes('disabled')).toBeDefined()
    await tab('传送')
    const coordinates = wrapper.findAll('input[type=number]')
    await coordinates[0]!.setValue(30000001)
    await wrapper.find('form').trigger('submit')
    expect(api.runTool).not.toHaveBeenCalled()
    await coordinates[0]!.setValue(1234567.125)
    await wrapper.find('form').trigger('submit')
    expect(api.runTool).toHaveBeenCalledWith(1, 'teleport', { target_player: 'Steve', x: 1234567.125, y: 64, z: 0 })
  })

  it('过大填充区域被阻止，有效操作直接发送且保留体积提示', async () => {
    await open(ToolsView)
    await tab('填充')
    await selectValue(wrapper, '.resource-select', 'minecraft:stone')
    const coordinates = wrapper.findAll('input[type=number]')
    await coordinates[3]!.setValue(32768)
    await wrapper.find('form').trigger('submit')
    expect(api.runTool).not.toHaveBeenCalled()
    await coordinates[3]!.setValue(1)
    await wrapper.find('form').trigger('submit')
    expect(wrapper.text()).toContain('区域体积 2 / 32768')
    expect(window.confirm).not.toHaveBeenCalled()
    expect(api.runTool).toHaveBeenCalledWith(1, 'fill', expect.objectContaining({ x2: 1, block_id: 'minecraft:stone' }))
  })

  it('viewer 的工具提交始终禁用', async () => {
    vi.mocked(api.getCurrentUser).mockResolvedValue({ id: 2, username: 'viewer', role: 'viewer', is_active: true })
    await open(ToolsView)
    await tab('传送')
    await wrapper.find('form').trigger('submit')
    expect(wrapper.find('button.primary-button').attributes('disabled')).toBeDefined()
    expect(api.runTool).not.toHaveBeenCalled()
  })

  it('发送中防止重复提交，并展示后端错误', async () => {
    let reject!: (error: unknown) => void
    vi.mocked(api.runTool).mockReturnValueOnce(new Promise((_, fail) => { reject = fail }))
    await open(ToolsView)
    await tab('传送')
    await wrapper.find('form').trigger('submit')
    await wrapper.find('form').trigger('submit')
    expect(api.runTool).toHaveBeenCalledTimes(1)
    reject(new AxiosError('remote', 'ERR_BAD_RESPONSE', undefined, undefined, { data: { detail: { code: 'REMOTE_AUTH_FAILED', message: 'MCSManager 认证失败' } }, status: 502, statusText: '', headers: {}, config: {} as never }))
    await flushPromises()
    expect(wrapper.find('[role=alert]').text()).toContain('MCSManager 认证失败')
  })

  it('将后端参数错误数组显示为可读字段错误', async () => {
    vi.mocked(api.runTool).mockRejectedValue(new AxiosError('validation', 'ERR_BAD_REQUEST', undefined, undefined, { data: { detail: [{ loc: ['body', 'x'], msg: '坐标超出范围' }] }, status: 422, statusText: '', headers: {}, config: {} as never }))
    await open(ToolsView)
    await tab('传送')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[role=alert]').text()).toContain('x：坐标超出范围')
  })
})

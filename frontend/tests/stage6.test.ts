import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import CatalogView from '../src/views/CatalogView.vue'
import ToolsView from '../src/views/ToolsView.vue'
import * as api from '../src/services/api'
import { selectValue } from './select'

vi.mock('../src/services/api', async importOriginal => ({
  ...await importOriginal<typeof import('../src/services/api')>(),
  getCurrentUser: vi.fn(), listServers: vi.fn(), getToolOptions: vi.fn(), runTool: vi.fn(),
}))
const item = (id: string, category = 'materials'): api.ResourceEntry => ({ id: `minecraft:${id}`, name_zh: '', name_en: '', aliases: [], category, max_level: 255 })
const diamond = { ...item('diamond'), name_zh: '钻石', aliases: ['gem'], max_stack_size: 64 }
const data: api.ToolOptions = { version: '26.3', available: true, message: null, items: [diamond, item('stone', 'blocks')], blocks: [], effects: [{ ...item('speed'), name_zh: '速度' }], structures: [], biomes: [], pois: [] }
const server = { id: 1, node_id: 1, name: 'Survival', remote_daemon_id: 'd', remote_instance_id: 'i', instance_type: null, reported_version: '26.3', last_status: '3' }
let wrapper: VueWrapper
beforeEach(() => {
  vi.mocked(api.getCurrentUser).mockResolvedValue({ id: 1, username: 'admin', role: 'admin', is_active: true })
  vi.mocked(api.listServers).mockResolvedValue([server, { ...server, id: 2 }])
  vi.mocked(api.getToolOptions).mockResolvedValue(data)
})
afterEach(() => wrapper?.unmount())
async function open(view = CatalogView, path = '/catalog?server=1') {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }] })
  await router.push(path)
  await router.isReady()
  wrapper = mount(view, { global: { plugins: [router] } })
  await flushPromises()
  return router
}

it('图鉴按名称、ID、别名搜索并按分类筛选', async () => {
  await open()
  expect(wrapper.findAll('.catalog-card')).toHaveLength(2)
  await wrapper.find('input[type=search]').setValue('gem')
  expect(wrapper.findAll('.catalog-card')).toHaveLength(1)
  expect(wrapper.find('.catalog-card').text()).toContain('钻石')
  await wrapper.find('input[type=search]').setValue('')
  await selectValue(wrapper, '.catalog-filters .app-select', 'blocks')
  expect(wrapper.find('.catalog-card').text()).toContain('minecraft:stone')
  expect(wrapper.find('.catalog-card').text()).toContain('未提供')
})

it('物品与效果跳转保留服务器和资源，viewer 只读浏览', async () => {
  await open()
  let query = new URL(wrapper.find('.catalog-card a').attributes('href'), 'http://test').searchParams
  expect(query.get('server')).toBe('1')
  expect(query.get('resource')).toBe('minecraft:diamond')
  await wrapper.findAll('button').find(button => button.text() === 'Buff 效果')!.trigger('click')
  expect(wrapper.find('.catalog-card').text()).toContain('速度')
  query = new URL(wrapper.find('.catalog-card a').attributes('href'), 'http://test').searchParams
  expect(query.get('tool')).toBe('effect')
  expect(query.get('resource')).toBe('minecraft:speed')
  wrapper.unmount()
  vi.mocked(api.getCurrentUser).mockResolvedValue({ id: 2, username: 'viewer', role: 'viewer', is_active: true })
  await open()
  expect(wrapper.findAll('.catalog-card')).toHaveLength(2)
  expect(wrapper.find('.catalog-card a').exists()).toBe(false)
  expect(api.runTool).not.toHaveBeenCalled()
})

it('分页保留已加载图标，返回第一页不会重新创建图片元素', async () => {
  vi.mocked(api.getToolOptions).mockResolvedValue({ ...data, items: Array.from({ length: 61 }, (_, index) => ({ ...item(`item_${index}`), icon: 'items/minecraft/diamond.png' })) })
  await open()
  expect(wrapper.findAll('.catalog-card:not([style*="display: none"])')).toHaveLength(60)
  const firstPageImage = wrapper.find('.catalog-card img').element
  await wrapper.findAll('button').find(button => button.text() === '下一页')!.trigger('click')
  expect(wrapper.findAll('.catalog-card:not([style*="display: none"])')).toHaveLength(1)
  await wrapper.find('.catalog-card:not([style*="display: none"]) button').trigger('click')
  await flushPromises()
  expect(wrapper.find('[role=status]').text()).toContain('minecraft:item_60')
  await wrapper.findAll('button').find(button => button.text() === '上一页')!.trigger('click')
  expect(wrapper.find('.catalog-card img').element).toBe(firstPageImage)
})

it('切换服务器后丢弃迟到的数据，版本缺失明确提示', async () => {
  let resolveOld!: (data: api.ToolOptions) => void
  vi.mocked(api.getToolOptions).mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve }))
  await open()
  vi.mocked(api.getToolOptions).mockResolvedValue({ ...data, available: false, message: '缺少 26.3.1 版本数据', items: [] })
  await selectValue(wrapper, '.server-picker .app-select', '2')
  await flushPromises()
  resolveOld(data)
  await flushPromises()
  expect(wrapper.text()).toContain('缺少 26.3.1 版本数据')
  expect(wrapper.find('.catalog-card').exists()).toBe(false)
})

it('图鉴选择自动填入工具，仍需管理员填写玩家并确认', async () => {
  await open(ToolsView, '/tools?server=1&tool=effect&resource=minecraft%3Aspeed')
  expect(wrapper.find('.resource-select').text()).toContain('minecraft:speed')
  expect(wrapper.find('h3').text()).toBe('Buff 效果')
  expect(wrapper.find('button.primary-button').attributes('disabled')).toBeDefined()
  expect(api.runTool).not.toHaveBeenCalled()
})

it('工具拒绝图鉴链接中不属于目标版本的资源', async () => {
  await open(ToolsView, '/tools?server=1&resource=minecraft%3Afake_item')
  expect(wrapper.find('[role=alert]').text()).toContain('不在当前服务器版本')
  expect(wrapper.find('.resource-select').text()).toContain('请选择')
})

it('显示已导入的平面图标并支持只查看有图标的资源', async () => {
  vi.mocked(api.getToolOptions).mockResolvedValue({ ...data, items: [{ ...diamond, icon: 'items/minecraft/diamond.png' }, item('stone', 'blocks')] })
  await open()
  expect(wrapper.find('.catalog-card img').attributes('src')).toContain('/catalog/26.3/icons/items/minecraft/diamond.png')
  expect(wrapper.text()).toContain('当前列表已收录图标 1 / 2')
  await wrapper.find('input[type=checkbox]').setValue(true)
  expect(wrapper.findAll('.catalog-card')).toHaveLength(1)
  expect(wrapper.find('.catalog-card').text()).toContain('钻石')
  await wrapper.find('input[type=checkbox]').setValue(false)
  expect(wrapper.findAll('.catalog-card')).toHaveLength(2)
})

it('图标加载失败时使用占位图', async () => {
  vi.mocked(api.getToolOptions).mockResolvedValue({ ...data, items: [{ ...diamond, icon: 'items/minecraft/diamond.png' }] })
  await open()
  await wrapper.find('.catalog-card img').trigger('error')
  expect(wrapper.find('.catalog-card img').exists()).toBe(false)
  expect(wrapper.find('.catalog-placeholder').exists()).toBe(true)
})

import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { AxiosError } from 'axios'
import ServerDetailView from '../src/views/ServerDetailView.vue'
import * as api from '../src/services/api'

vi.mock('../src/services/api', async importOriginal => ({
  ...await importOriginal<typeof import('../src/services/api')>(),
  getCurrentUser: vi.fn(), getServer: vi.fn(),
}))

const detail: api.ServerDetail = {
  id: 1, node_id: 1, name: 'Survival', node_name: 'Test node', remote_daemon_id: 'd', remote_instance_id: 'i',
  instance_type: 'minecraft/java', reported_version: '26.3', last_status: '3', remote_status: '3',
  current_players: 2, max_players: 20, process_info: null, disk_usage: 2097152, remote_error_code: null, remote_error_message: null,
}
let wrapper: VueWrapper
beforeEach(() => {
  vi.mocked(api.getCurrentUser).mockResolvedValue({ id: 1, username: 'admin', role: 'admin', is_active: true })
  vi.mocked(api.getServer).mockResolvedValue(detail)
})
afterEach(() => wrapper?.unmount())

async function open() {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/servers/:id', component: ServerDetailView },
    { path: '/:pathMatch(.*)*', component: { template: '<div />' } },
  ] })
  await router.push('/servers/1')
  await router.isReady()
  wrapper = mount(ServerDetailView, { global: { plugins: [router] } })
  await flushPromises()
}

it('加载并展示实时详情', async () => {
  await open()
  expect(api.getServer).toHaveBeenCalledWith(1)
  expect(wrapper.text()).toContain('Survival')
  expect(wrapper.text()).toContain('26.3')
  expect(wrapper.text()).toContain('2 / 20')
  expect(wrapper.text()).not.toContain('无法读取服务器详情')
})

it('版本为空时仍展示详情，并解释 Docker Ping 配置', async () => {
  vi.mocked(api.getServer).mockResolvedValue({ ...detail, reported_version: null })
  await open()
  expect(wrapper.text()).toContain('未识别')
  expect(wrapper.text()).toContain('MCSManager 尚未返回 Minecraft 版本')
  expect(wrapper.text()).toContain('Daemon 所在环境')
  expect(wrapper.text()).toContain('2 / 20')
  expect(wrapper.text()).not.toContain('无法读取服务器详情')
})

it('读取失败时显示后端的实际错误', async () => {
  vi.mocked(api.getServer).mockRejectedValue(new AxiosError('not found', 'ERR_BAD_REQUEST', undefined, undefined, { data: { detail: '服务器不存在' }, status: 404, statusText: '', headers: {}, config: {} as never }))
  await open()
  expect(wrapper.text()).toContain('无法读取服务器详情：服务器不存在')
})

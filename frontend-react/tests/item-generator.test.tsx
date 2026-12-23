import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { App } from '../src/App'
import { ConfirmProvider } from '../src/ConfirmDialog'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
const button = (name: string) => screen.getByRole('button', { name })
const player = () => screen.getByLabelText<HTMLInputElement>('目标玩家')
const send = '确认并发放'
function mount(path: string, id = '', role = 'admin', signedIn = true) {
  const native = { id, name: '生存服', state: 'running', ready: true, version: '26.3' }
  const catalog = { available: true, version: '26.3', items: [{ id: 'minecraft:stick', name_zh: '木棍' }] }
  const user = { id: 1, username: 'tester', role, is_active: true }
  const commands: { url: string; body: unknown }[] = []
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/auth/login')) { signedIn = true; return json({ user }) }
    if (url.endsWith('/auth/me')) return signedIn ? json(user) : json({ message: '未登录' }, 401)
    if (url.endsWith('/runtime/instances')) return json(id ? [native] : [])
    if (url.endsWith('/servers')) return json(id ? [{ id: Number(id), name: '远程服' }] : [])
    if (url.endsWith(`/servers/${id}/tools/options`)) return json({ ...catalog, items: [{ id: 'minecraft:stone', name_zh: '石头' }] })
    if (url.endsWith(`/runtime/instances/${id}/catalog`)) return json(catalog)
    if (url.endsWith(`/runtime/instances/${id}`)) return json(native)
    if (init.method === 'POST') {
      commands.push({ url, body: JSON.parse(String(init.body)) })
      return json({ success: true })
    }
    return json([])
  })
  vi.stubGlobal('fetch', fetcher)
  render(<MemoryRouter initialEntries={[path]}><ConfirmProvider><App /></ConfirmProvider></MemoryRouter>)
  return { native, catalog, commands, fetcher }
}

it('opens the built-in catalog from the panel without a server', async () => {
  mount('/dashboard')
  const links = await screen.findAllByRole('link', { name: /自定义物品生成器/ })
  expect(links.map(link => link.getAttribute('href'))).toEqual(['/item-generator', '/item-generator'])
  fireEvent.click(links[1])
  await screen.findByLabelText('目标玩家')
  fireEvent.change(player(), { target: { value: 'Alex' } })
  expect((button('复制命令') as HTMLButtonElement).disabled).toBe(false)
  expect(screen.queryByRole('button', { name: send })).toBeNull()
  fireEvent.click(button('从图鉴选择'))
  fireEvent.change(screen.getByLabelText('搜索物品'), { target: { value: 'minecraft:stick' } })
  expect(screen.getByRole('button', { name: /木棍/ })).toBeTruthy()
})

it('preserves a remote login target and isolates a numeric native ID from it', async () => {
  mount('/item-generator?server=13', '13', 'admin', false)
  fireEvent.change(await screen.findByLabelText('用户名'), { target: { value: 'tester' } })
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'fixture' } })
  fireEvent.click(button('登录'))
  await screen.findByLabelText('自定义发放：石头')
  fireEvent.change(player(), { target: { value: 'Alex' } })
  expect(screen.queryByRole('button', { name: send })).toBeNull()
  await screen.findByRole('option', { name: /生存服/ })
  fireEvent.change(screen.getByLabelText('图鉴与目标实例'), { target: { value: 'native:13' } })
  await screen.findByLabelText('自定义发放：木棍')
  expect(player().value).toBe('')
  expect(await screen.findByRole('button', { name: send })).toBeTruthy()
})

it('keeps viewers in copy mode even on a running native instance', async () => {
  mount('/item-generator?native=14', '14', 'viewer')
  await screen.findByText(/当前账号仅可生成/)
  expect(screen.queryByRole('button', { name: send })).toBeNull()
  expect(button('复制命令')).toBeTruthy()
})

it('refreshes stale version data before allowing delivery', async () => {
  const { catalog } = mount('/item-generator?native=15', '15')
  catalog.version = '1.21.5'
  await screen.findByText('Java 1.21.5')
  expect(screen.queryByRole('button', { name: send })).toBeNull()
  catalog.version = '26.3'
  fireEvent.click(button('刷新实例状态'))
  await screen.findByRole('button', { name: send })
  expect(screen.getByText('Java 26.3')).toBeTruthy()
})

it.each(['running', 'stopped'])('rechecks %s instance after confirmation, never posts on cancel', async state => {
  const id = state === 'running' ? '16' : '17'
  const { commands, native } = mount(`/item-generator?native=${id}`, id)
  await screen.findByRole('button', { name: send })
  fireEvent.change(player(), { target: { value: 'Alex' } })
  fireEvent.click(button(send))
  const dialog = within(await screen.findByRole('alertdialog'))
  expect(dialog.getByText(/生存服/)).toBeTruthy()
  const command = 'give Alex minecraft:stick 1'
  expect(dialog.getByText(command)).toBeTruthy()
  expect(commands).toEqual([])
  fireEvent.click(dialog.getByRole('button', { name: '取消' }))
  await waitFor(() => expect((button(send) as HTMLButtonElement).disabled).toBe(false))
  expect(commands).toEqual([])
  fireEvent.click(button(send))
  native.state = state
  fireEvent.click(button('确认操作'))
  if (state === 'stopped') {
    await screen.findByText(/实例状态或版本已变化/)
    expect(screen.queryByRole('button', { name: send })).toBeNull()
    expect(commands).toEqual([])
  } else {
    await screen.findByText(/命令已发送/)
    expect(commands).toEqual([{ url: `/api/v1/runtime/instances/${id}/command`, body: { command, confirm: true } }])
  }
})

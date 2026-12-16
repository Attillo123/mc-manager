import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { App, ServerDetail } from '../src/App'
import { ApiError, request } from '../src/api/client'
import { bytes, players, safeRedirect } from '../src/paths'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const user = { id: 1, username: 'viewer', role: 'viewer', is_active: true }
const detail = { id: 1, name: 'Cached server', node_name: 'Node', node_id: 1, remote_daemon_id: 'daemon', remote_instance_id: 'instance', instance_type: null, reported_version: null, last_status: '0', current_players: 0, max_players: 20, remote_status: null, disk_usage: 0, process_info: null, remote_error_code: 'REMOTE_AUTH_FAILED', remote_error_message: '远端暂不可用' }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const mount = (path: string) => render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>)
describe('session and page contracts', () => {
  it('redirects an unauthenticated deep link, logs in and preserves the target', async () => {
    let authenticated = false
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('/auth/login')) { authenticated = true; return json({ user }) }
      if (url.endsWith('/auth/me')) return authenticated ? json(user) : json({ code: 'HTTP_401', message: '未登录' }, 401)
      return json(detail)
    }); vi.stubGlobal('fetch', fetcher)
    mount('/servers/1')
    fireEvent.change(await screen.findByLabelText('用户名'), { target: { value: 'viewer' } })
    expect(screen.queryByText(/Vue|React/)).toBeNull()
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'fixture' } })
    fireEvent.click(screen.getByRole('button', { name: '登录' }))
    expect(await screen.findByText('Cached server')).toBeTruthy()
    expect(screen.getByText('0 / 20')).toBeTruthy()
    expect(screen.getByText('未识别', { selector: 'dd' })).toBeTruthy()
    expect(screen.getByRole('link', { name: '玩家管理' }).getAttribute('href')).toBe('/players?server=1')
    expect(fetcher.mock.calls.filter(([url]) => url === '/api/v1/servers/1')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '刷新状态' }))
    await waitFor(() => expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/status'))).toHaveLength(1))
  })
  it('distinguishes loading, empty data and permission errors', async () => {
    let resolve!: (value: Response) => void
    const pendingList = new Promise<Response>(done => { resolve = done })
    vi.stubGlobal('fetch', vi.fn((url: string) => url.endsWith('/auth/me') ? Promise.resolve(json(user)) : pendingList))
    mount('/servers')
    expect(await screen.findByText('正在加载实例…')).toBeTruthy()
    resolve(json([]))
    expect(await screen.findByText('暂无服务器实例')).toBeTruthy()
    cleanup()
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/auth/me') ? json(user) : json({ code: 'HTTP_403', message: '拒绝访问', request_id: 'reference' }, 403)))
    mount('/servers')
    expect(await screen.findByText(/权限不足：拒绝访问/)).toBeTruthy()
    expect(screen.queryByText('暂无服务器实例')).toBeNull()
  })
  it('expires on a protected API 401 and does not pretend a failed logout succeeded', async () => {
    let initialSession = true
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/auth/me') && initialSession) { initialSession = false; return json(user) }
      return json({ code: 'HTTP_401', message: '过期' }, 401)
    }))
    mount('/servers')
    expect(await screen.findByLabelText('密码')).toBeTruthy()
    cleanup()
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/auth/me') ? json(user) : url.endsWith('/logout') ? json({ message: '服务暂不可用' }, 503) : json([])))
    mount('/servers')
    fireEvent.click(await screen.findByRole('button', { name: '退出登录' }))
    expect(await screen.findByText('服务暂不可用')).toBeTruthy()
    expect(screen.getByText('只读账号')).toBeTruthy()
  })
  it('keeps stale detail responses from overwriting the new instance', async () => {
    let first!: (response: Response) => void
    vi.stubGlobal('fetch', vi.fn((url: string) => url.endsWith('/1') ? new Promise<Response>(done => { first = done }) : Promise.resolve(json({ ...detail, id: 2, name: 'Second server' }))))
    render(<MemoryRouter initialEntries={['/servers/1']}><Routes><Route path="/servers/:id" element={<><ServerDetail onExpired={() => {}} /><NavigateButton /></>} /></Routes></MemoryRouter>)
    fireEvent.click(screen.getByText('Second instance'))
    expect(await screen.findByText('Second server')).toBeTruthy()
    first(json(detail))
    await waitFor(() => expect(screen.queryByText('Cached server')).toBeNull())
  })
})
import { useNavigate } from 'react-router-dom'
function NavigateButton() { const navigate = useNavigate(); return <button onClick={() => navigate('/servers/2')}>Second instance</button> }
describe('API and formatting', () => {
  it('sends same-origin cookies, preserves error fields and accepts 204', async () => {
    const fetcher = vi.fn(async (_url: string, _options?: RequestInit) => json({ code: 'HTTP_422', message: '参数无效', detail: [{ loc: ['body', 'username'], msg: 'required' }], request_id: 'request' }, 422))
    vi.stubGlobal('fetch', fetcher)
    await expect(request('/auth/login', { method: 'POST', body: '{}' })).rejects.toMatchObject({ status: 422, code: 'HTTP_422', requestId: 'request', detail: [{ loc: ['body', 'username'], msg: 'required' }] })
    expect(fetcher.mock.calls[0][1]).toMatchObject({ credentials: 'include', cache: 'no-store' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))
    await expect(request('/auth/logout', { method: 'POST' })).resolves.toBeUndefined()
    expect(new ApiError(403, 'HTTP_403', 'denied', null, null).status).toBe(403)
  })
  it('accepts only implemented redirects and keeps zero distinct from unavailable', () => {
    expect(safeRedirect('/react/dashboard')).toBe('/react/dashboard')
    expect(safeRedirect('/react/nodes')).toBe('/react/nodes')
    expect(safeRedirect('/react/tools?server=2')).toBe('/react/tools?server=2')
    expect(safeRedirect('/servers/12?from=vue')).toBe('/react/servers/12?from=vue')
    expect(safeRedirect('/dashboard')).toBe('/react/dashboard')
    expect(safeRedirect('/servers')).toBe('/react/servers')
    for (const value of ['//evil.test', 'https://evil.test', '/react/login', '/react/servers/../login', '/react/servers%2f1', '/react/servers\\evil']) expect(safeRedirect(value)).toBe('/react/servers')
    expect(safeRedirect('/react/servers/12')).toBe('/react/servers/12')
    expect(safeRedirect('/react/backups?server=1')).toBe('/react/backups?server=1')
    expect(players(0, 20)).toBe('0 / 20'); expect(players(null, 20)).toBe('不可用'); expect(players(-1, -1)).toBe('不可用')
    expect(bytes(0)).toBe('0 KB'); expect(bytes(null)).toBe('不可用')
  })
})


describe('native navigation', () => {
  it.each(['players', 'tools', 'catalog', 'whitelist', 'gamerules', 'backups'])('opens the correct instance tab via /%s', async page => {
    const native = { id: '13', name: '生存服', state: 'stopped' }
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('/auth/me')) return json(user)
      if (url.endsWith('/runtime/instances')) return json([native])
      if (url.endsWith('/servers')) return json([])
      if (url.endsWith('/runtime/instances/13')) return json(native)
      return json([], 404)
    })
    vi.stubGlobal('fetch', fetcher)
    mount('/' + page)
    const option = await screen.findByRole('option', { name: /生存服/ })
    fireEvent.change(option.closest('select')!, { target: { value: 'native:13' } })
    const nav = await screen.findByRole('navigation', { name: '实例功能' })
    expect(nav.querySelector('[aria-current="page"]')?.getAttribute('href')).toBe(`/native-runtime/13?tab=${page === 'catalog' ? 'tools' : page}`)
    await waitFor(() => expect(fetcher.mock.calls.some(([url]) => url.endsWith('/runtime/instances/13'))).toBe(true))
    expect(fetcher.mock.calls.some(([url]) => url.includes('/servers/'))).toBe(false)
  })
  it('keeps previous links working and validates redirect IDs', async () => {
    expect(safeRedirect('/native-runtime/test-1?tab=files')).toBe('/react/native-runtime/test-1?tab=files')
    expect(safeRedirect('/native-runtime/../files')).toBe('/react/servers')
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/auth/me') ? json(user) : json([], 404)))
    mount('/native-runtime?instance=test-1')
    const nav = await screen.findByRole('navigation', { name: '实例功能' })
    expect(nav.querySelector('[aria-current="page"]')?.getAttribute('href')).toBe('/native-runtime/test-1')
  })
})

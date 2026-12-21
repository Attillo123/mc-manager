import { NativeInstallWizard } from '../src/NativeInstallWizard'
import { ConfirmProvider } from '../src/ConfirmDialog'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { NativeRuntimePage } from '../src/NativeRuntimePage'
import { safeRedirect } from '../src/paths'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })
const viewer = { id: 1, username: 'viewer', role: 'viewer', is_active: true } as const
const admin = { ...viewer, role: 'admin' } as const
const instance = { id: 'survival-east', name: 'Survival East', jar: 'server.jar', memory_mb: 2048, port: 25565, state: 'running', ready: true, pid: 411, exit_code: null, recovery_required: false }
const health = { service: 'mc-runtime', api_version: 'v1', status: 'ok', capabilities: ['instances', 'logs', 'players', 'backup', 'lifecycle', 'console', 'restore'] }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const mount = (user: typeof viewer | typeof admin, onExpired?: () => void, initialEntry = '/native-runtime') => render(<MemoryRouter initialEntries={[initialEntry]}><ConfirmProvider><Routes>
  <Route path="/native-runtime/:id?" element={<NativeRuntimePage user={user} onExpired={onExpired} />} />
</Routes></ConfirmProvider></MemoryRouter>)

describe('native runtime page', () => {
  it('preserves the native entry through login redirects', () => {
    expect(safeRedirect('/react/native-runtime')).toBe('/react/native-runtime')
    expect(safeRedirect('/native-runtime')).toBe('/react/native-runtime')
  })
  it('explains that runtime setup is required and never requests a legacy MCSManager route', async () => {
    const fetcher = vi.fn(async (_url: string) => json({ code: 'HTTP_404', message: 'Not found' }, 404))
    vi.stubGlobal('fetch', fetcher)
    mount(viewer)
    expect(await screen.findByText(/请运维人员配置并启用 NATIVE_RUNTIME_URL 与 NATIVE_RUNTIME_TOKEN/)).toBeTruthy()
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/api/v1/runtime/health'])
  })

  it.each([
    { status: 404, message: 'Not found', requestId: 'disabled-ref', expected: '原生运行时尚未启用。' },
    { status: 503, message: '原生运行服务暂不可用。', requestId: 'offline-ref', expected: '原生运行服务当前不可用。原生运行服务暂不可用。（请求编号：offline-ref）' },
    { status: 502, message: '原生运行服务请求超时。', requestId: 'timeout-ref', expected: '原生运行服务当前不可用。原生运行服务请求超时。（请求编号：timeout-ref）' },
    { status: 0, message: '', requestId: '', expected: '原生运行服务当前不可用。请求超时或连接中断，请核对状态后再试。' },
  ])('distinguishes health failure $status and never automatically retries it', async ({ status, message, requestId, expected }) => {
    vi.useFakeTimers()
    const fetcher = vi.fn(async (_url: string) => {
      if (status === 0) throw new TypeError('Failed to fetch')
      return json({ message, request_id: requestId }, status)
    })
    vi.stubGlobal('fetch', fetcher)
    await act(async () => { mount(viewer) })
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain(expected)
    if (status === 404) expect(alert.textContent).toContain('NATIVE_RUNTIME_URL')
    else expect(alert.textContent).not.toContain('NATIVE_RUNTIME_URL')
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/api/v1/runtime/health'])
    expect(screen.queryByText('暂无已登记的原生实例。')).toBeNull()
  })

  it('opens the linked installer and switches between instance forms without losing input', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/health')) return json({ ...health, capabilities: [...health.capabilities, 'install'] })
      if (url.endsWith('/instances')) return json([instance])
      return json([])
    }))
    mount(admin, undefined, '/native-runtime?create=1')
    const create = await screen.findByRole('button', { name: '创建原生实例' })
    const register = screen.getByRole('button', { name: '登记已有目录' })
    expect(create.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(register)
    expect(create.getAttribute('aria-expanded')).toBe('false')
    expect(register.getAttribute('aria-expanded')).toBe('true')
    fireEvent.change(screen.getByRole('textbox', { name: '显示名称' }), { target: { value: 'South' } })
    fireEvent.click(create)
    expect(register.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(register)
    expect((screen.getByRole('textbox', { name: '显示名称' }) as HTMLInputElement).value).toBe('South')
    fireEvent.click(register)
    expect(register.getAttribute('aria-expanded')).toBe('false')
    expect(create.getAttribute('aria-expanded')).toBe('false')
  })

  it('shows read-only native instance details to viewers without exposing write controls', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/health')) return json(health)
      if (url.endsWith('/instances')) return json([instance])
      if (url.includes('/logs?')) return json({ epoch: 'a1', next_cursor: 0, truncated: false, lines: [{ seq: 1, text: 'Done (1.2s)!' }] })
      if (url.endsWith('/players')) return json({ players: ['Alex'], online_count: 1, max_players: 20, refreshed: true })
      if (url.endsWith('/backups')) return json([{ id: 'a'.repeat(32), created_at: '2026-12-14T00:00:00Z', bytes: 1048576, sha256: 'b'.repeat(64) }])
      if (url.endsWith('/whitelist')) return json({ enabled: false, entries: [], source: 'server' })
      if (url.endsWith('/backup-schedule')) return json({ enabled: false, interval_hours: 24, retention: 7, last_run: null, next_run: null })
      if (url.includes('/files?')) return json([])
      return json(instance)
    }))
    mount(viewer)
    const link = await screen.findByRole('link', { name: /Survival East/ })
    expect(screen.queryByRole('button', { name: '登记已有目录' })).toBeNull()
    expect(screen.queryByRole('button', { name: '创建原生实例' })).toBeNull()
    fireEvent.click(link)
    expect(await screen.findByText('server.jar')).toBeTruthy()
    expect(await screen.findByText('Alex')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '启动' })).toBeNull()
    expect(screen.queryByRole('button', { name: '停止' })).toBeNull()
    expect(screen.queryByRole('button', { name: '登记实例' })).toBeNull()
    expect(screen.queryByRole('region', { name: '原生实例列表' })).toBeNull()
    expect(screen.queryByRole('button', { name: '保存端口' })).toBeNull()
    fireEvent.click(screen.getByRole('link', { name: '玩家' }))
    expect(screen.getByText('Alex')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '踢出' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: '玩家名称' })).toBeNull()
    fireEvent.click(screen.getByRole('link', { name: '文件管理' }))
    expect(screen.getByRole('heading', { name: '实例文件' })).toBeTruthy()
    fireEvent.click(screen.getByRole('link', { name: '终端' }))
    expect(screen.getByRole('heading', { name: '实时控制台' })).toBeTruthy()
    expect(await screen.findByText('Done (1.2s)!')).toBeTruthy()
    fireEvent.click(screen.getByRole('link', { name: '备份' }))
    expect(await screen.findByText('1.0 MiB')).toBeTruthy()
  })

  it('locks the running port and preserves player actions on cancellation without sending a command', async () => {
    const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
      if (options?.method === 'POST') return json({ success: true })
      if (url.endsWith('/players')) return json({ players: ['Alex'], online_count: 1, max_players: 20, refreshed: true })
      if (url.endsWith('/backups')) return json([])
      if (url.endsWith('/survival-east')) return json(instance)
      return json({})
    })
    vi.stubGlobal('fetch', fetcher)
    mount(admin, undefined, '/native-runtime/survival-east')
    expect((await screen.findByRole('spinbutton', { name: '游戏端口' }) as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '保存端口' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('link', { name: '玩家' }))
    expect(screen.getAllByText('Alex')).toHaveLength(1)
    expect(screen.getByRole('link', { name: '查看终端回执' }).getAttribute('href')).toBe('/native-runtime/survival-east?tab=console')
    fireEvent.click(screen.getByRole('button', { name: '踢出' }))
    expect(screen.getByRole('alertdialog').textContent).toContain('kick Alex')
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    const player = screen.getByRole('textbox', { name: '玩家名称' }) as HTMLInputElement
    const action = screen.getByRole('combobox', { name: '账号操作' }) as HTMLSelectElement
    fireEvent.change(player, { target: { value: 'Steve' } })
    fireEvent.change(action, { target: { value: 'pardon' } })
    fireEvent.click(screen.getByRole('button', { name: '执行' }))
    expect(screen.getByRole('alertdialog').textContent).toContain('pardon Steve')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '取消' })) })
    expect(player.value).toBe('Steve')
    expect(action.value).toBe('pardon')
    expect(fetcher.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false)
  })

  it('requires a separate confirmation for each admin action, sends confirm true and never retries a failed write', async () => {
    const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
      if (url.endsWith('/health')) return json(health)
      if (url.endsWith('/instances') && options?.method !== 'POST') return json([instance])
      if (url.endsWith('/start')) return json({ success: true })
      if (url.endsWith('/stop')) return json({ code: 'RESULT_UNKNOWN', message: '原生运行服务暂不可用。' }, 502)
      if (url.includes('/logs?')) return json({ epoch: 'a1', next_cursor: 0, truncated: false, lines: [] })
      if (url.endsWith('/players')) return json({ players: [], online_count: 0, max_players: 20, refreshed: true })
      if (url.endsWith('/backups')) return json([])
      if (url.endsWith('/whitelist')) return json({ enabled: false, entries: [], source: 'server' })
      if (url.endsWith('/backup-schedule')) return json({ enabled: false, interval_hours: 24, retention: 7, last_run: null, next_run: null })
      if (url.includes('/files?')) return json([])
      return json(instance)
    })
    vi.stubGlobal('fetch', fetcher)
    mount(admin)
    fireEvent.click(await screen.findByRole('link', { name: /Survival East/ }))
    fireEvent.click(await screen.findByRole('button', { name: '启动' }))
    fireEvent.click(await screen.findByRole('button', { name: '确认操作' }))
    await waitFor(() => expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'POST').length).toBe(1))
    const startCall = fetcher.mock.calls.find(([url]) => url.endsWith('/start'))
    expect(startCall?.[1]?.body).toBe(JSON.stringify({ confirm: true }))
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    fireEvent.click(await screen.findByRole('button', { name: '确认操作' }))
    expect(await screen.findByText(/系统没有自动重试/)).toBeTruthy()
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/stop'))).toHaveLength(1)
  })

  it('suggests a free port, rejects duplicates and sends the selected number when installing', async () => {
    const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
      if (url.endsWith('/versions')) return json([{ id: '1.21', type: 'release' }])
      if (url.endsWith('/versions/1.21')) return json({ id: '1.21', java_major: 21, available_java: [21], supported: true, size: 1024 })
      if (options?.method === 'POST') return json({ id: 'job', instance_id: 'new', version: '1.21', state: 'queued', progress: 0 })
      return json([])
    })
    vi.stubGlobal('fetch', fetcher)
    render(<ConfirmProvider><NativeInstallWizard instances={[instance]} onOpen={vi.fn()} /></ConfirmProvider>)
    const select = screen.getByRole('button', { name: '选择版本' }) as HTMLButtonElement
    await waitFor(() => expect(select.disabled).toBe(false))
    fireEvent.click(select)
    await screen.findByText('已匹配 Java 21')
    fireEvent.click(screen.getByRole('button', { name: '配置实例' }))
    fireEvent.change(screen.getByLabelText(/原生实例 ID/), { target: { value: 'new' } })
    fireEvent.change(screen.getByLabelText('显示名称'), { target: { value: 'New' } })
    const port = screen.getByLabelText(/游戏端口/) as HTMLInputElement
    expect(port.value).toBe('25566')
    fireEvent.change(port, { target: { value: '25565' } })
    fireEvent.click(screen.getByRole('button', { name: '核对配置' }))
    expect(await screen.findByText(/端口 25565 已被其他实例占用/)).toBeTruthy()
    fireEvent.change(port, { target: { value: '25664' } })
    fireEvent.click(screen.getByRole('button', { name: '核对配置' }))
    expect(screen.getByText('25664')).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: '下载并创建实例' }))
    fireEvent.click(await screen.findByRole('button', { name: '确认操作' }))
    await waitFor(() => expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1))
    const [url, options] = fetcher.mock.calls.find(([, options]) => options?.method === 'POST')!
    expect(url).toBe('/api/v1/runtime/installs')
    expect(JSON.parse(String(options?.body))).toEqual({ id: 'new', name: 'New', version: '1.21', memory_mb: 2048, port: 25664, eula_accepted: true, confirm: true })
  })

  it('updates the stopped instance from the confirmed port receipt without fetching the list again', async () => {
    const stopped = { ...instance, state: 'stopped', ready: false }
    const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
      if (url.endsWith('/health')) return json(health)
      if (url.endsWith('/instances')) return json([stopped])
      if (url.endsWith('/port')) return json({ success: true, data: { ...stopped, port: 25664 } })
      if (url.endsWith('/survival-east')) return json(stopped)
      if (url.endsWith('/backups')) return json([])
      return json({ lines: [], entries: [] })
    })
    vi.stubGlobal('fetch', fetcher)
    mount(admin)
    fireEvent.click(await screen.findByRole('link', { name: /Survival East/ }))
    fireEvent.change(await screen.findByRole('spinbutton', { name: '游戏端口' }), { target: { value: '25664' } })
    fireEvent.click(screen.getByRole('button', { name: '保存端口' }))
    fireEvent.click(await screen.findByRole('button', { name: '确认操作' }))
    expect(await screen.findByText(/游戏端口已更新为 25664/)).toBeTruthy()
    expect(screen.getByText('25664')).toBeTruthy()
    const updates = fetcher.mock.calls.filter(([url]) => url.endsWith('/port'))
    expect(updates).toHaveLength(1)
    expect(updates[0][0]).toBe('/api/v1/runtime/instances/survival-east/port')
    expect(JSON.parse(String(updates[0][1]?.body))).toEqual({ port: 25664, confirm: true })
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/instances'))).toHaveLength(1)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('registers an existing directory only after confirmation with the Fastify confirm field', async () => {
    const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
      if (url.endsWith('/health')) return json(health)
      if (url.endsWith('/instances') && options?.method === 'POST') return json({ success: true, data: instance })
      if (url.endsWith('/instances')) return json([])
      if (url.includes('/logs?')) return json({ epoch: 'a1', next_cursor: 0, truncated: false, lines: [] })
      if (url.endsWith('/players')) return json({ players: [], online_count: 0, max_players: 20, refreshed: true })
      if (url.endsWith('/backups')) return json([])
      if (url.endsWith('/whitelist')) return json({ enabled: false, entries: [], source: 'server' })
      if (url.endsWith('/backup-schedule')) return json({ enabled: false, interval_hours: 24, retention: 7, last_run: null, next_run: null })
      if (url.includes('/files?')) return json([])
      return json(instance)
    })
    vi.stubGlobal('fetch', fetcher)
    mount(admin)
    fireEvent.change(await screen.findByLabelText('原生实例 ID'), { target: { value: 'survival-east' } })
    fireEvent.change(screen.getByLabelText('显示名称'), { target: { value: 'Survival East' } })
    fireEvent.change(screen.getByLabelText('服务器 JAR 文件名'), { target: { value: 'server.jar' } })
    fireEvent.click(screen.getByRole('button', { name: '登记实例' }))
    fireEvent.click(await screen.findByRole('button', { name: '确认操作' }))
    await waitFor(() => expect(fetcher.mock.calls.some(([url, options]) => url.endsWith('/instances') && options?.method === 'POST')).toBe(true))
    const registration = fetcher.mock.calls.find(([url, options]) => url.endsWith('/instances') && options?.method === 'POST')
    expect(JSON.parse(String(registration?.[1]?.body))).toEqual({ id: 'survival-east', name: 'Survival East', jar: 'server.jar', memory_mb: 2048, port: 25565, confirm: true })
  })

  it('cancels writes and confirms command, backup and restore independently', async () => {
    const backupId = 'a'.repeat(32)
    const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
      if (options?.method === 'POST') return json({ success: true })
      if (url.endsWith('/health')) return json(health)
      if (url.endsWith('/instances')) return json([instance])
      if (url.includes('/logs?')) return json({ epoch: 'a1', next_cursor: 0, truncated: false, lines: [] })
      if (url.endsWith('/players')) return json({ players: [], online_count: 0, max_players: 20, refreshed: true })
      if (url.endsWith('/backups')) return json([{ id: backupId, created_at: '2026-12-14T00:00:00Z', bytes: 0, sha256: 'b'.repeat(64) }])
      if (url.endsWith('/whitelist')) return json({ enabled: false, entries: [], source: 'server' })
      if (url.endsWith('/backup-schedule')) return json({ enabled: false, interval_hours: 24, retention: 7, last_run: null, next_run: null })
      if (url.includes('/files?')) return json([])
      return json(instance)
    })
    vi.stubGlobal('fetch', fetcher)
    mount(admin)
    fireEvent.click(await screen.findByRole('link', { name: /Survival East/ }))
    await screen.findByText('server.jar')
    fireEvent.click(screen.getByRole('button', { name: '创建备份' }))
    fireEvent.click(await screen.findByRole('button', { name: '取消' }))
    expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: '创建备份' }))
    fireEvent.click(await screen.findByRole('button', { name: '确认操作' }))
    fireEvent.click(screen.getByRole('link', { name: '备份' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '恢复' }).hasAttribute('disabled')).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '恢复' }))
    fireEvent.click(await screen.findByRole('button', { name: '确认操作' }))
    fireEvent.click(screen.getByRole('link', { name: '终端' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '发送命令' }).hasAttribute('disabled')).toBe(false))
    fireEvent.change(screen.getByLabelText('命令'), { target: { value: 'say hello' } })
    fireEvent.click(screen.getByRole('button', { name: '发送命令' }))
    fireEvent.click(await screen.findByRole('button', { name: '确认操作' }))
    await waitFor(() => expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(3))
    const writes = fetcher.mock.calls.filter(([, options]) => options?.method === 'POST')
    expect(writes.map(([url, options]) => [url, JSON.parse(String(options?.body))])).toEqual([
      ['/api/v1/runtime/instances/survival-east/backups', { confirm: true }],
      ['/api/v1/runtime/instances/survival-east/restore', { backup_id: backupId, confirm: true }],
      ['/api/v1/runtime/instances/survival-east/command', { command: 'say hello', confirm: true }],
    ])
  })

  it('shows permission and session failures instead of treating them as missing setup', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ message: '拒绝访问', request_id: 'native-ref' }, 403)))
    mount(viewer)
    expect(await screen.findByText('权限不足：拒绝访问（请求编号：native-ref）')).toBeTruthy()
    cleanup()
    const expired = vi.fn()
    vi.stubGlobal('fetch', vi.fn(async () => json({ message: '会话已过期' }, 401)))
    mount(viewer, expired)
    await waitFor(() => expect(expired).toHaveBeenCalledTimes(1))
  })

  it('discards delayed responses after selecting another native instance', async () => {
    let resolveFirst!: (value: Response) => void
    const second = { ...instance, id: 'second', name: 'Second native instance' }
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/health')) return json(health)
      if (url.endsWith('/instances')) return json([instance, second])
      if (url.endsWith('/survival-east')) return new Promise<Response>(resolve => { resolveFirst = resolve })
      if (url.includes('/logs?')) return json({ epoch: 'a1', next_cursor: 0, truncated: false, lines: [] })
      if (url.endsWith('/players')) return json({ players: [], online_count: 0, max_players: 20, refreshed: true })
      if (url.endsWith('/backups')) return json([])
      if (url.endsWith('/whitelist')) return json({ enabled: false, entries: [], source: 'server' })
      if (url.endsWith('/backup-schedule')) return json({ enabled: false, interval_hours: 24, retention: 7, last_run: null, next_run: null })
      if (url.includes('/files?')) return json([])
      return json(second)
    }))
    mount(viewer)
    fireEvent.click(await screen.findByRole('link', { name: /Survival East/ }))
    await waitFor(() => expect(resolveFirst).toBeTypeOf('function'))
    expect(screen.queryByRole('link', { name: /Second native instance/ })).toBeNull()
    fireEvent.click(screen.getByRole('link', { name: /返回实例列表/ }))
    fireEvent.click(await screen.findByRole('link', { name: /Second native instance/ }))
    await screen.findByText('Second native instance', { selector: 'dd' })
    resolveFirst(json(instance))
    await waitFor(() => expect(screen.queryByText('Survival East', { selector: 'dd' })).toBeNull())
  })
  it('loads a stopped instance without sending a player command', async () => {
    const stopped = { ...instance, state: 'stopped', ready: false, pid: undefined, version: '26.4', java_major: 25 }
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('/health')) return json(health)
      if (url.endsWith('/instances')) return json([stopped])
      if (url.includes('/logs?')) return json({ lines: [] })
      if (url.endsWith('/backups')) return json([])
      if (url.endsWith('/whitelist')) return json({ enabled: false, entries: [], source: 'server' })
      if (url.endsWith('/backup-schedule')) return json({ enabled: false, interval_hours: 24, retention: 7, last_run: null, next_run: null })
      if (url.includes('/files?')) return json([])
      return json(stopped)
    })
    vi.stubGlobal('fetch', fetcher)
    mount(viewer)
    fireEvent.click(await screen.findByRole('link', { name: /Survival East/ }))
    expect(await screen.findByText('26.4')).toBeTruthy()
    expect(screen.getByText('25')).toBeTruthy()
    expect(screen.getByText(/就绪后可查看在线玩家/)).toBeTruthy()
    expect(fetcher.mock.calls.some(([url]) => url.endsWith('/players'))).toBe(false)
  })
})

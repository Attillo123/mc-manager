import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { App } from '../src/App'
import { DashboardPage } from '../src/DashboardPage'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const user = { id: 1, username: 'preview-admin', role: 'admin', is_active: true }
const node = { id: 2, name: 'Test node', base_url: 'http://panel.test', has_api_key: true, is_enabled: true, last_tested_at: null, last_test_status: 'success' }
const servers = [
  { id: 5, node_id: 2, remote_daemon_id: 'daemon', remote_instance_id: 'instance-5', name: 'Running server', instance_type: 'minecraft', reported_version: '26.3', last_status: '3' },
  { id: 6, node_id: 2, remote_daemon_id: 'daemon', remote_instance_id: 'instance-6', name: 'Stopped server', instance_type: 'minecraft', reported_version: null, last_status: '0' },
]
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('React dashboard page', () => {
  it('opens as a protected React route and summarizes the current API data', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url)
      if (url.endsWith('/auth/me')) return json(user)
      if (url.endsWith('/health')) return json({ status: 'ok', database: 'ok' })
      if (url.endsWith('/nodes')) return json([node])
      if (url.endsWith('/servers')) return json(servers)
      if (url.endsWith('/runtime/instances')) return json([])
      return json({})
    }))

    render(<MemoryRouter initialEntries={['/dashboard']}><App /></MemoryRouter>)

    expect(await screen.findByRole('heading', { name: /1 台服务器在线/ })).toBeTruthy()
    expect(screen.getByRole('heading', { name: '仪表盘', level: 1 })).toBeTruthy()
    expect(screen.getByText((_, el) => el?.tagName === 'STRONG' && el.textContent === '01 / 01')).toBeTruthy()
    expect(screen.getByText('数据库：正常')).toBeTruthy()
    expect(screen.getByRole('link', { name: '仪表盘' }).getAttribute('href')).toBe('/dashboard')
    expect(screen.getByRole('link', { name: '查看服务器' }).getAttribute('href')).toBe('/servers')
    expect(screen.getByRole('link', { name: /在线状态与玩家操作/ }).getAttribute('href')).toBe('/players?server=5')
    expect(screen.getByRole('link', { name: /查看备份任务与状态/ }).getAttribute('href')).toBe('/backups?server=5')
    expect(calls).toEqual(expect.arrayContaining(['/api/v1/health', '/api/v1/nodes', '/api/v1/servers']))
  })

  it('shows the empty state only after the server list successfully loads empty', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/health')) return json({ status: 'ok', database: 'ok' })
      if (url.endsWith('/nodes')) return json([])
      if (url.endsWith('/servers')) return json([])
      if (url.endsWith('/runtime/instances')) return json([])
      return json({})
    }))

    render(<MemoryRouter><DashboardPage onExpired={() => {}} /></MemoryRouter>)

    expect(await screen.findByText('还没有同步服务器')).toBeTruthy()
    expect(screen.getByRole('heading', { name: /方块世界/ })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('preserves partial failures and retries the overview without inventing zero counts', async () => {
    let failed = true
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (failed) return json({ code: 'UPSTREAM_UNAVAILABLE', message: 'Unavailable' }, 503)
      if (url.endsWith('/health')) return json({ status: 'ok', database: 'ok' })
      if (url.endsWith('/nodes')) return json([node])
      if (url.endsWith('/servers')) return json(servers)
      if (url.endsWith('/runtime/instances')) return json([])
      return json({})
    }))

    render(<MemoryRouter><DashboardPage onExpired={() => {}} /></MemoryRouter>)

    expect(await screen.findByText('部分概况暂时无法读取，请检查后端连接后刷新页面。')).toBeTruthy()
    expect(screen.getByText('服务器列表暂不可用')).toBeTruthy()
    expect(screen.queryByText('还没有同步服务器')).toBeNull()
    failed = false
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('heading', { name: /1 台服务器在线/ })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('expires the React session if an overview endpoint rejects the session', async () => {
    const onExpired = vi.fn()
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/nodes')
      ? json({ code: 'HTTP_401', message: 'Expired' }, 401)
      : url.endsWith('/health') ? json({ status: 'ok', database: 'ok' }) : json([])))

    render(<MemoryRouter><DashboardPage onExpired={onExpired} /></MemoryRouter>)

    await screen.findByText('服务器列表暂不可用')
    expect(onExpired).toHaveBeenCalledOnce()
  })
})

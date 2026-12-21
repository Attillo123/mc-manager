import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, Link, RouterProvider } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmProvider } from '../src/ConfirmDialog'
import { NativeConsole } from '../src/NativeConsole'
import { NativeFiles } from '../src/NativeFiles'
import { QuickJump } from '../src/QuickJump'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function workspace(element: React.ReactNode) {
  const router = createMemoryRouter([
    { path: '/native-runtime/a', element: <>{element}<Link to="/other">离开</Link></> },
    { path: '*', element: <p>已跳转</p> },
  ], { basename: '/react', initialEntries: ['/react/native-runtime/a?tab=files'] })
  render(<ConfirmProvider><RouterProvider router={router} /></ConfirmProvider>)
  return router
}

describe('quick jump', () => {
  it('jumps by port without losing the current tab or waiting for the other source', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/servers') ? new Promise<Response>(() => {}) :
      json([{ name: '生存服', id: 'b', state: 'running', port: 25566 }])))
    const close = vi.fn()
    const router = workspace(<QuickJump tab="files" pages={[]} onClose={close} onExpired={vi.fn()} />)
    const search = screen.getByRole('combobox')
    fireEvent.change(search, { target: { value: '25566 运行中' } })
    expect(await screen.findByRole('option', { name: /生存服/ })).toBeTruthy()
    fireEvent.keyDown(search, { key: 'Enter' })
    await waitFor(() => expect(router.state.location.pathname).toBe('/react/native-runtime/b'))
    expect(router.state.location.search).toBe('?tab=files')
    expect(close).toHaveBeenCalledOnce()
  })

  it('keeps MCSManager results and keyboard navigation when the optional runtime is disabled', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/servers') ?
      json([{ name: '测试服', id: 9, remote_instance_id: 'test', last_status: '3' }]) : json({}, 404)))
    const pages = [{ label: '仪表盘', icon: 'dashboard' as const, to: '/dashboard', detail: '总览' }]
    const router = workspace(<QuickJump tab="overview" pages={pages} onClose={vi.fn()} onExpired={vi.fn()} />)
    await screen.findByRole('option', { name: /测试服/ })
    expect(screen.queryByRole('alert')).toBeNull()
    const search = screen.getByRole('combobox')
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    fireEvent.keyDown(search, { key: 'Enter' })
    await waitFor(() => expect(router.state.location.pathname).toBe('/react/servers/9'))
  })
})

async function openEditor(canEdit = true, status = 200, name = 'server.properties') {
  const entry = { name, path: name, directory: false, bytes: 8 }
  const file = { ...entry, content: 'motd=old', revision: 'a'.repeat(64) }
  const writes: unknown[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url.includes('/files?')) return json([entry])
    if (init.method === 'PUT') {
      const body = JSON.parse(String(init.body))
      writes.push(body)
      if (status !== 200) return json({ message: '冲突' }, status)
      file.content = body.content
      file.revision = 'b'.repeat(64)
      return json({ success: true })
    }
    return json(file)
  }))
  const router = workspace(<NativeFiles id="a" canEdit={canEdit} />)
  fireEvent.click(await screen.findByText(name))
  const editor = await screen.findByLabelText<HTMLTextAreaElement>('文件内容')
  return { router, writes, editor }
}

describe('file workspace', () => {
  it('guards navigation, cancels without losing edits, and re-reads the revision after saving', async () => {
    const { editor, router, writes } = await openEditor()
    fireEvent.change(editor, { target: { value: 'motd=new' } })
    fireEvent.click(screen.getByText('离开'))
    fireEvent.click(await screen.findByText('取消'))
    expect(editor.value).toBe('motd=new')
    expect(router.state.location.pathname).toBe('/react/native-runtime/a')
    for (const content of ['motd=new', 'motd=next']) {
      fireEvent.change(editor, { target: { value: content } })
      fireEvent.keyDown(editor, { key: 's', ctrlKey: true })
      await screen.findByText('已保存')
    }
    expect(writes).toEqual([
      { path: 'server.properties', content: 'motd=new', revision: 'a'.repeat(64) },
      { path: 'server.properties', content: 'motd=next', revision: 'b'.repeat(64) },
    ])
    fireEvent.click(screen.getByText('离开'))
    await screen.findByText('已跳转')
  })

  it('keeps the draft on a version conflict until the user confirms discarding it', async () => {
    const { editor } = await openEditor(true, 409)
    fireEvent.change(editor, { target: { value: 'draft' } })
    fireEvent.click(screen.getByText('保存文件'))
    expect((await screen.findByRole('alert')).textContent).toContain('请先复制草稿')
    expect(editor.value).toBe('draft')
    fireEvent.click(screen.getByText('离开'))
    fireEvent.click(await screen.findByText('确认操作'))
    await screen.findByText('已跳转')
  })

  it.each([[false, 'ops.json'], [true, 'eula.txt']] as const)('keeps the editor read-only for admin=%s file=%s', async (admin, name) => {
    const { editor, writes } = await openEditor(admin, 200, name)
    expect(editor.readOnly).toBe(true)
    fireEvent.keyDown(editor, { key: 's', metaKey: true })
    expect(writes).toHaveLength(0)
  })
})

it('filters by log prefix, copies only matches and resumes with a clean buffer after restart', async () => {
  const socket = { onmessage: (_event: { data: string }) => {}, close: vi.fn() }
  vi.stubGlobal('WebSocket', class { constructor() { return socket } })
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
  const messages = ['[12:00:00] [Server thread/INFO]: error count: 0', '[Server thread/WARN]: lag', '[Server thread/ERROR]: failed']
  const logs = { epoch: 'one', next_cursor: 3, truncated: false, lines: messages.map((text, index) => ({ text, seq: index + 1 })) }
  render(<NativeConsole id="a" initialLogs={logs} onFrame={vi.fn()} onExpired={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /错误 1/ }))
  fireEvent.click(screen.getByText('复制结果'))
  await screen.findByText('已复制')
  expect(copy).toHaveBeenCalledWith(messages[2])
  fireEvent.change(screen.getByLabelText('查找'), { target: { value: 'missing' } })
  fireEvent.click(screen.getByText('清除筛选'))
  fireEvent.click(screen.getByText('暂停跟随'))
  act(() => socket.onmessage({ data: JSON.stringify({ logs: { ...logs, epoch: 'two', next_cursor: 1, lines: [{ seq: 1, text: 'restarted' }] } }) }))
  expect(screen.queryByText('restarted')).toBeNull()
  fireEvent.click(screen.getByText('继续跟随'))
  expect(screen.getByText('restarted')).toBeTruthy()
  expect(screen.queryByText(/error count/)).toBeNull()
})

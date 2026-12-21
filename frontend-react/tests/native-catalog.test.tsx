import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { NativeGamerules } from '../src/NativeGamerules'
import { NativeCatalog } from '../src/NativeCatalog'
import { ConfirmProvider } from '../src/ConfirmDialog'

const instance = { id: 'test-catalog', version: '26.3', running: true, canManage: true, busy: false }
const catalog = () => render(<NativeCatalog {...instance} onError={vi.fn()} onCommand={vi.fn()} onNotice={vi.fn()} />)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('lists exact rules without treating defaults as readings; refreshes and writes the selected rule', async () => {
  const name = 'minecraft:advance_time'
  const get = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/gamerules')) return Response.json({ available: true, version: '26.3', rules: [
      { name, name_zh: '时间流逝', description: '昼夜循环', type: 'bool', default: true },
      { name: 'minecraft:random_tick_speed', name_zh: '随机刻速率', type: 'int', minimum: 0, maximum: 2147483647, default: 3 },
    ] })
    return Response.json({ name, value: init.method === 'PUT' ? 'true' : 'false', refreshed: true })
  })
  vi.stubGlobal('fetch', get)
  render(<ConfirmProvider><NativeGamerules {...instance} /></ConfirmProvider>)
  await screen.findByText('时间流逝')
  expect(screen.getAllByText('当前：未读取')).toHaveLength(2)
  expect(screen.getByText('默认：开启')).toBeTruthy()
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '昼夜' } })
  fireEvent.click(screen.getByText('刷新当前值（1）'))
  await screen.findByText('当前：关闭')
  expect(get.mock.calls[1][0]).toBe('/api/v1/runtime/instances/test-catalog/gamerules/minecraft%3Aadvance_time')
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'true' } })
  fireEvent.click(screen.getByText('应用'))
  expect(get).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByText('确认操作'))
  await screen.findByText('当前：开启')
  expect(get.mock.calls[2][1]).toMatchObject({ method: 'PUT', body: JSON.stringify({ value: 'true' }) })
})

it('reuses a matching block icon, shows locate results inline and reuses the cached registry on remount', async () => {
  const stone = { id: 'minecraft:stone', name_zh: '石头', name_en: 'Stone' }
  const candle = { id: 'minecraft:black_candle', name_zh: '黑色蜡烛', name_en: 'Black Candle', icon: 'items/minecraft/black_candle.png' }
  const cake = { id: 'minecraft:black_candle_cake', name_zh: '插有蜡烛的蛋糕', name_en: 'Cake with Candle' }
  const target = 'minecraft:stronghold'
  const get = vi.fn(async (url: string, _init: RequestInit) => url.endsWith('/locate')
    ? Response.json({ target, status: 'found', coordinates: '-45 ~ 20', distance: '52' })
    : Response.json({ available: true, version: '26.3', items: [{ ...stone, icon: 'items/minecraft/stone.png' }, candle], blocks: [stone, cake], structures: [{ id: target, name_zh: '要塞' }] }))
  vi.stubGlobal('fetch', get)
  const first = catalog()
  await screen.findByText('石头')
  fireEvent.click(screen.getByRole('tab', { name: /方块/ }))
  expect(first.container.querySelector('img')?.getAttribute('src')).toBe('/api/v1/catalog/26.3/icons/items/minecraft/stone.png')
  const cakeIcon = screen.getByText('插有蜡烛的蛋糕').closest('article')?.querySelector('img')
  expect(cakeIcon?.getAttribute('src')).toBe('/api/v1/catalog/26.3/icons/items/minecraft/black_candle.png')
  expect(cakeIcon?.getAttribute('title')).toBe('关联物品：minecraft:black_candle')
  fireEvent.click(screen.getByRole('tab', { name: /结构图鉴/ }))
  fireEvent.click(screen.getByText('定位'))
  await screen.findByText('坐标：-45 ~ 20')
  expect(screen.getByText('距离：52 格')).toBeTruthy()
  expect(JSON.parse(String(get.mock.calls[1][1].body))).toEqual({ kind: 'structure', target, confirm: true })
  first.unmount()
  catalog()
  await waitFor(() => expect(screen.getByText('石头')).toBeTruthy())
  expect(get).toHaveBeenCalledTimes(2)
})

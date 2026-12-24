import { MemoryRouter } from 'react-router-dom'
import { CatalogPage } from '../src/ManagementPages'
import { afterEach, expect, it, vi } from 'vitest'
import { buildCustomGiveCommand, commandByteLength, ENCHANTMENTS, supportsDataComponents, type CustomItemDraft } from '../src/customItem'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import sword from '../../shared/item-core/sword.fixture.json'
import { CustomItemEditor, initialDraft } from '../src/CustomItemEditor'
import { enchantmentHints, enchantmentsConflict } from '../src/enchantmentCompatibility'
import { NativeCatalog } from '../src/NativeCatalog'
import { ConfirmProvider, confirmAction } from '../src/ConfirmDialog'

const draft: CustomItemDraft = { player: 'Alex', amount: '1', name: '剑', color: '#ff5555', rainbow: true, bold: true, italic: false, underline: false, strikethrough: false, lore: '', enchantments: [{ id: 'minecraft:sharpness', level: '255' }], unbreakable: false, hideTooltip: false }
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('keeps the original editor command and UTF-8 length for the offline fixture', () => {
  const { itemId, amount, enchantments, ...fields } = sword.draft
  const command = buildCustomGiveCommand(itemId, {
    ...initialDraft(fields.player, String(amount)), ...fields,
    enchantments: enchantments.map(({ id, level }) => ({ id, level: String(level) })),
  })
  expect(command).toBe(sword.command)
  expect(commandByteLength(command)).toBe(sword.bytes)
})

it('builds modern rainbow-name and sharpness-255 component syntax', () => {
  const command = buildCustomGiveCommand('minecraft:netherite_sword', draft)
  expect(command).toContain('custom_name={text:"",italic:false,bold:true,extra:[{text:"剑",color:"#ff5555"')
  expect(command).toContain('enchantments={"minecraft:sharpness":255}')
  expect(buildCustomGiveCommand('minecraft:netherite_spear', { ...draft, enchantments: [{ id: 'minecraft:lunge', level: '3' }] })).toContain('"minecraft:lunge":3')
  expect(command).toMatch(/^give Alex minecraft:netherite_sword\[.*\] 1$/)
  expect(commandByteLength(command)).toBe(new TextEncoder().encode(command).length)
})

it('serializes lore as an item component and escapes user text', () => {
  const command = buildCustomGiveCommand('minecraft:stick', { ...draft, name: 'A "sword"', rainbow: false, lore: '第一行\n第二行' })
  expect(command).toContain('text:"A \\"sword\\""')
  expect(command).toContain('lore=[{text:"第一行",italic:false}')
  expect(command).toContain('{text:"第二行",italic:false}')
})

it('keeps the sample name, lore and level-255 enchantment under the server byte limit', () => {
  const command = buildCustomGiveCommand('minecraft:netherite_sword', {
    ...draft, name: '彩虹神剑', lore: '由你亲手铸造\n锋利无双',
  })
  expect(commandByteLength(command)).toBeLessThanOrEqual(512)
})

it('rejects bad player, amount, enchantment and unsafe text inputs', () => {
  expect(() => buildCustomGiveCommand('minecraft:stick', { ...draft, player: '@a' })).toThrow('玩家名称')
  expect(() => buildCustomGiveCommand('minecraft:stick', { ...draft, amount: '1.5' })).toThrow('数量')
  expect(() => buildCustomGiveCommand('minecraft:stick', { ...draft, amount: '65' })).toThrow('数量')
  expect(() => buildCustomGiveCommand('minecraft:stick', { ...draft, enchantments: [{ id: 'minecraft:sharpness', level: '0' }] })).toThrow('1–255')
  expect(() => buildCustomGiveCommand('minecraft:stick', { ...draft, enchantments: [{ id: 'minecraft:sharpness', level: '256' }] })).toThrow('1–255')
  expect(() => buildCustomGiveCommand('minecraft:stick', { ...draft, enchantments: [{ id: 'minecraft:sharpness', level: '1.5' }] })).toThrow('1–255')
  expect(() => buildCustomGiveCommand('minecraft:stick', { ...draft, enchantments: [{ id: '', level: '1' }] })).toThrow('选择一种附魔')
  expect(() => buildCustomGiveCommand('minecraft:stick', { ...draft, enchantments: [{ id: 'minecraft:sharpness', level: '2' }, { id: 'minecraft:sharpness', level: '3' }] })).toThrow('不能重复')
  expect(() => buildCustomGiveCommand('minecraft:stick', { ...draft, name: 'bad\u0001name' })).toThrow('控制字符')
  expect(() => buildCustomGiveCommand('minecraft:stick', { ...draft, lore: Array.from({ length: 17 }, () => 'x').join('\n') })).toThrow('最多 16 行')
})

it('gates unsupported or unrecognized Minecraft versions', () => {
  expect(supportsDataComponents(undefined)).toBe(false)
  expect(supportsDataComponents('1.20.4')).toBe(false)
  expect(supportsDataComponents('1.20.5')).toBe(false)
  expect(supportsDataComponents('1.21.4')).toBe(false)
  expect(supportsDataComponents('1.21.5')).toBe(true)
  expect(supportsDataComponents('1.22.0')).toBe(true)
  expect(supportsDataComponents('1.21.5-pre1')).toBe(false)
  expect(supportsDataComponents('26.3')).toBe(true)
  expect(supportsDataComponents('27.0')).toBe(false)
})

it('covers each enchantment once and distinguishes attack, equipment and action requirements', () => {
  const { groups, hints } = enchantmentHints('minecraft:stick', false)
  expect(groups.flatMap(group => group.options).map(e => e.id).sort()).toEqual(ENCHANTMENTS.map(e => e.id).sort())
  expect([...hints.values()].every(h => !h.detail.includes('服务器的附魔定义'))).toBe(true)
  expect(hints.get('minecraft:sharpness')?.status).toBe('likely')
  expect(hints.get('minecraft:knockback')?.status).toBe('likely')
  expect(hints.get('minecraft:protection')?.detail).toContain('护甲槽')
  expect(hints.get('minecraft:unbreaking')?.detail).toContain('没有耐久值')
  expect(hints.get('minecraft:quick_charge')?.status).toBe('unlikely')
  expect(enchantmentHints('minecraft:crossbow', false).hints.get('minecraft:quick_charge')?.status).toBe('likely')
  expect(enchantmentHints('mod:custom_bow', false).hints.get('minecraft:infinity')?.status).toBe('conditional')
  expect(enchantmentHints('minecraft:iron_spear', false, '1.21.5').hints.get('minecraft:lunge')?.detail).toContain('1.21.11')
})

it('matches vanilla exclusions symmetrically without treating loyalty and channeling as exclusive', () => {
  const conflicts = (id: string) => ENCHANTMENTS.filter(e => enchantmentsConflict('minecraft:' + id, e.id)).map(e => e.id.slice(10))
  expect(conflicts('sharpness')).toEqual(['smite', 'bane_of_arthropods', 'impaling', 'density', 'breach'])
  expect(conflicts('protection')).toEqual(['fire_protection', 'blast_protection', 'projectile_protection'])
  expect(conflicts('feather_falling')).toEqual([])
  expect(conflicts('depth_strider')).toEqual(['frost_walker'])
  expect(conflicts('fortune')).toEqual(['silk_touch'])
  expect(conflicts('mending')).toEqual(['infinity'])
  expect(conflicts('piercing')).toEqual(['multishot'])
  expect(conflicts('riptide')).toEqual(['loyalty', 'channeling'])
  expect(conflicts('loyalty')).toEqual(['riptide'])
  expect(conflicts('channeling')).toEqual(['riptide'])
  let pairs = 0
  for (const a of ENCHANTMENTS) {
    expect(enchantmentsConflict(a.id, a.id)).toBe(false)
    for (const b of ENCHANTMENTS) {
      if (!enchantmentsConflict(a.id, b.id)) continue
      expect(enchantmentsConflict(b.id, a.id)).toBe(true)
      if (a.id < b.id) pairs++
    }
  }
  expect(pairs).toBe(27)
})

it('marks only conflicts with other rows, allows copying multiple conflicts and clears resolved hints', async () => {
  const sword = { id: 'minecraft:diamond_sword', name_zh: '钻石剑', name_en: 'Diamond Sword' }
  const writeText = vi.fn(async (_text: string) => {})
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  render(<CustomItemEditor item={sword} items={[sword]} onPick={vi.fn()} version="26.3" initial={draft} players={[]} disabled={false} onCancel={vi.fn()} />)
  const select = (n: number) => screen.getByLabelText('附魔 ' + n) as HTMLSelectElement
  const change = (n: number, id: string) => fireEvent.change(select(n), { target: { value: 'minecraft:' + id } })
  const add = () => fireEvent.click(screen.getByRole('button', { name: '添加附魔' }))
  expect(within(select(1)).getByRole('option', { name: '亡灵杀手' })).toBeTruthy()
  add()
  expect(within(select(2)).getByRole('option', { name: '亡灵杀手 · 互斥' })).toHaveProperty('disabled', false)
  change(2, 'smite')
  add()
  change(3, 'breach')
  expect(screen.getAllByText('原版互斥')).toHaveLength(3)
  expect(document.getElementById(select(1).getAttribute('aria-describedby')!)?.textContent).toContain('与「亡灵杀手」、「破甲」互斥')
  fireEvent.click(screen.getByRole('button', { name: '复制命令' }))
  await screen.findByText('已复制')
  expect(writeText).toHaveBeenCalledWith(expect.stringContaining('"minecraft:sharpness":255,"minecraft:smite":1,"minecraft:breach":1'))
  change(2, 'knockback')
  expect(screen.getAllByText('原版互斥')).toHaveLength(2)
  fireEvent.click(screen.getByLabelText('移除附魔 3'))
  expect(screen.queryByText('原版互斥')).toBeNull()
  expect(screen.queryByText(/效果不一定叠加/)).toBeNull()
})

it('updates hints on item and unbreakable changes without altering the draft or blocking copy', async () => {
  const stick = { id: 'minecraft:stick', name_zh: '木棍', name_en: 'Stick' }
  const bow = { id: 'minecraft:bow', name_zh: '弓', name_en: 'Bow' }
  const initial = { ...draft, enchantments: [{ id: 'minecraft:infinity', level: '255' }, { id: 'minecraft:unbreaking', level: '3' }] }
  const props = { items: [stick, bow], initial, version: '26.3', players: [], disabled: false, onPick: vi.fn(), onCancel: vi.fn() }
  const writeText = vi.fn(async (_text: string) => {})
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const { rerender } = render(<CustomItemEditor {...props} item={stick} />)
  const selection = screen.getByLabelText('附魔 1') as HTMLSelectElement
  const hint = () => document.getElementById(selection.getAttribute('aria-describedby')!)?.textContent
  expect(hint()).toContain('通常不触发')
  expect(selection.selectedOptions[0].disabled).toBe(false)
  expect(selection.options).toHaveLength(ENCHANTMENTS.length) // placeholder, minus the other row
  fireEvent.click(screen.getByRole('button', { name: '复制命令' }))
  await screen.findByText('已复制')
  expect(writeText).toHaveBeenCalledWith(buildCustomGiveCommand(stick.id, initial))
  rerender(<CustomItemEditor {...props} item={bow} />)
  expect(hint()).toContain('通常可触发')
  expect(selection.value).toBe('minecraft:infinity')
  expect(screen.getByLabelText('命令预览')).toHaveProperty('value', buildCustomGiveCommand(bow.id, initial))
  fireEvent.click(screen.getByRole('switch', { name: '不可破坏' }))
  expect(screen.getByText(/已开启不可破坏/)).toBeTruthy()
})

it('opens the full-width editor, keeps cancelled edits and sends only after confirmation', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ available: true, version: '26.3', items: [{ id: 'minecraft:netherite_sword', name_zh: '下界合金剑', name_en: 'Netherite Sword' }, { id: 'minecraft:stick', name_zh: '木棍', name_en: 'Stick', icon: 'items/minecraft/stick.png' }], blocks: [] }))
  const dispatch = vi.fn(async (_command: string) => true)
  const onCommand = async (command: string) => await confirmAction(command) ? dispatch(command) : false
  render(<ConfirmProvider><NativeCatalog id="custom-item-test" version="26.3" running busy={false} canManage players={['Alex']} onError={vi.fn()} onCommand={onCommand} onNotice={vi.fn()} /></ConfirmProvider>)
  const card = (await screen.findByText('下界合金剑')).closest('article')!
  fireEvent.click(within(card).getByRole('button', { name: '自定义发放' }))
  const editor = screen.getByRole('region', { name: /自定义发放：下界合金剑/ })
  const fields = within(editor)
  fireEvent.change(fields.getByLabelText('目标玩家'), { target: { value: 'Alex' } })
  fireEvent.change(fields.getByLabelText('自定义名称'), { target: { value: '彩虹剑' } })
  fireEvent.click(fields.getByLabelText('彩虹渐变'))
  fireEvent.click(fields.getByRole('button', { name: '添加附魔' }))
  fireEvent.change(fields.getByLabelText('附魔 1'), { target: { value: 'minecraft:sharpness' } })
  fireEvent.change(fields.getByLabelText('附魔等级 1'), { target: { value: '255' } })
  fireEvent.click(fields.getByRole('button', { name: '从图鉴选择' }))
  const picker = within(screen.getByRole('dialog', { name: '选择基础物品' }))
  fireEvent.change(picker.getByLabelText('搜索物品'), { target: { value: '木棍' } })
  fireEvent.click(picker.getByRole('button', { name: /木棍/ }))
  expect(fields.getByLabelText('命令预览')).toHaveProperty('value', expect.stringContaining('minecraft:stick'))
  fireEvent.click(fields.getByRole('button', { name: '添加附魔' }))
  fireEvent.change(fields.getByLabelText('附魔 2'), { target: { value: 'minecraft:infinity' } })
  expect(fields.getByText('通常不触发')).toBeTruthy()
  fireEvent.click(fields.getByRole('button', { name: '添加附魔' }))
  fireEvent.change(fields.getByLabelText('附魔 3'), { target: { value: 'minecraft:mending' } })
  expect(fields.getAllByText('原版互斥')).toHaveLength(2)
  expect(fields.getByAltText('木棍').getAttribute('src')).toBe('/api/v1/catalog/26.3/icons/items/minecraft/stick.png')
  fireEvent.click(fields.getByRole('button', { name: '确认并发放' }))
  fireEvent.click(await screen.findByRole('button', { name: '取消' }))
  expect(dispatch).not.toHaveBeenCalled()
  expect(fields.getByLabelText('自定义名称')).toHaveProperty('value', '彩虹剑')
  await waitFor(() => expect(fields.getByRole('button', { name: '确认并发放' })).toHaveProperty('disabled', false))
  fireEvent.click(fields.getByRole('button', { name: '确认并发放' }))
  fireEvent.click(await screen.findByRole('button', { name: '确认操作' }))
  await waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1))
  expect(dispatch.mock.calls[0][0]).toContain('"minecraft:sharpness":255')
  expect(dispatch.mock.calls[0][0]).toContain('"minecraft:infinity":1')
  expect(dispatch.mock.calls[0][0]).toContain('"minecraft:mending":1')
  expect(dispatch.mock.calls[0][0]).toContain('minecraft:stick')
  await waitFor(() => expect(screen.queryByRole('region', { name: /自定义发放：/ })).toBeNull())
})

it('keeps styles, palette, quantity and tooltip settings in sync with the command', () => {
  const sword = { id: 'minecraft:netherite_sword', name_zh: '下界合金剑', name_en: 'Netherite Sword' }
  render(<CustomItemEditor item={sword} items={[sword]} onPick={vi.fn()} version="26.3" initial={draft} players={[]} disabled={false} onSubmit={vi.fn()} onCancel={vi.fn()} />)
  const command = screen.getByLabelText('命令预览') as HTMLTextAreaElement
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  click('斜体')
  expect(command.value).toContain('italic:true')
  click('深蓝')
  expect(screen.getByLabelText('彩虹渐变').getAttribute('aria-pressed')).toBe('false')
  expect(command.value).toContain('color:"#0000aa",italic:true')
  click('增加数量')
  expect(command.value).toMatch(/ 2$/)
  fireEvent.click(screen.getByRole('switch', { name: '隐藏物品提示' }))
  expect(command.value).toContain('hide_tooltip:true')
  click('彩虹渐变')
  fireEvent.change(screen.getByLabelText('自定义名称'), { target: { value: '剑'.repeat(25) } })
  expect(screen.getByRole('button', { name: '确认并发放' })).toHaveProperty('disabled', true)
  expect(screen.getByRole('status').textContent).toContain('超出')
})

it('uses the remote catalog for copy only and resets the editor on server change', async () => {
  const stick = { id: 'minecraft:stick', name_zh: '木棍', name_en: 'Stick', aliases: ['木棒'] }
  const air = { id: 'minecraft:air', name_zh: '空气', name_en: 'Air' }
  const get = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/servers')) return Response.json([{ id: 1, name: 'One' }, { id: 2, name: 'Two' }])
    if (url.endsWith('/instances')) return Response.json([])
    return Response.json({ available: true, version: '26.3', items: [stick, air] })
  })
  vi.stubGlobal('fetch', get)
  render(<MemoryRouter><CatalogPage user={{ id: 1, username: 'admin', role: 'admin', is_active: true }} /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: '自定义命令' }))
  fireEvent.change(screen.getByLabelText('目标玩家'), { target: { value: 'Alex' } })
  expect(screen.getByLabelText('命令预览')).toHaveProperty('value', 'give Alex minecraft:stick 1')
  expect(screen.queryByRole('button', { name: '确认并发放' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '从图鉴选择' }))
  const picker = within(screen.getByRole('dialog', { name: '选择基础物品' }))
  expect(picker.queryByText('空气')).toBeNull()
  fireEvent.change(picker.getByLabelText('搜索物品'), { target: { value: '木棒' } })
  expect(picker.getByText('木棍')).toBeTruthy()
  fireEvent.click(picker.getByRole('button', { name: '取消' }))
  fireEvent.change(screen.getByLabelText('服务器实例'), { target: { value: '2' } })
  fireEvent.click(await screen.findByRole('button', { name: '自定义命令' }))
  expect(screen.getByLabelText('目标玩家')).toHaveProperty('value', '')
  expect(get.mock.calls.every(([, init]) => !init.method || init.method === 'GET')).toBe(true)
})

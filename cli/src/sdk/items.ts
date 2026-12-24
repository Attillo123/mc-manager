import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import builtin from '../../../backend/app/data/minecraft/26.3/items.json'
import { canGive, itemName, searchItems } from '../../../shared/item-core/catalog'
import {
  buildCustomGiveCommand, commandByteLength, COMMAND_LIMIT_BYTES, ENCHANTMENTS,
  initialDraft, NAME_COLORS, supportsDataComponents, type CustomItemDraft,
} from '../../../shared/item-core/customItem'
import { enchantmentHints, enchantmentsConflict, hintLabels } from '../../../shared/item-core/enchantmentCompatibility'
import { claim, issue, previewId, stale, type PreviewStore } from './previews'
import { catalogFor, deliveryBlock, serverId, status, who } from './panel'
import type { Connect } from './profiles'
import { failure, PanelError, success, tool } from './result'

function loadOffline() {
  return { items: builtin, catalog: { catalogSource: 'builtin', version: '26.3', serverId: null } }
}

export const searchInput = z.strictObject({
  serverId: serverId.optional(),
  query: z.string().trim().min(1),
  limit: z.int().min(1).max(50).default(10),
  offset: z.int().nonnegative().default(0),
})

export const previewInput = z.strictObject({
  serverId: serverId.optional(),
  draft: z.strictObject({
    itemId: z.string().min(1), player: z.string(), amount: z.int().min(1).max(64).default(1),
    name: z.string().optional(), lore: z.string().optional(),
    color: z.enum(NAME_COLORS.map(([, hex]) => hex)).optional(),
    rainbow: z.boolean().optional(), bold: z.boolean().optional(), italic: z.boolean().optional(),
    underline: z.boolean().optional(), strikethrough: z.boolean().optional(),
    unbreakable: z.boolean().optional(), hideTooltip: z.boolean().optional(),
    enchantments: z.array(z.strictObject({
      id: z.enum(ENCHANTMENTS.map(e => e.id)), level: z.int().min(1).max(255),
    })).max(ENCHANTMENTS.length).optional(),
  }),
})

async function search(connect: Connect, { query, offset, limit, serverId }: z.output<typeof searchInput>) {
  const { items, catalog } = serverId ? await catalogFor(await connect(), serverId) : loadOffline()
  const matches = searchItems(items, query)
  const page = matches.slice(offset, offset + limit).map(item => ({
    id: item.id, name: itemName(item), name_zh: item.name_zh, name_en: item.name_en,
  }))
  return { ok: true, data: { ...catalog, items: page, total: matches.length, limit, offset } } as const
}

function enchantmentWarnings(itemId: string, draft: CustomItemDraft, version: string) {
  const warnings: string[] = []
  const { hints } = enchantmentHints(itemId, draft.unbreakable, version)
  const selected = ENCHANTMENTS.filter(e => draft.enchantments.some(entry => entry.id === e.id))
  for (const [index, entry] of selected.entries()) {
    const hint = hints.get(entry.id)
    if (hint && hint.status !== 'likely') warnings.push(`「${entry.name}」${hintLabels[hint.status]}：${hint.detail}`)
    const conflicts = selected.slice(0, index).filter(other => enchantmentsConflict(entry.id, other.id))
    if (conflicts.length) warnings.push(`「${entry.name}」与${conflicts.map(e => `「${e.name}」`).join('、')}原版互斥，效果不一定叠加。`)
  }
  return warnings
}

type Input = z.output<typeof previewInput>
type Client = Awaited<ReturnType<Connect>>
export type Delivery = {
  store: PreviewStore
  confirm: (message: string, signal: AbortSignal) => Promise<boolean>
  signal?: AbortSignal
}

function build(input: Input, { items, catalog }: Awaited<ReturnType<typeof catalogFor>> | ReturnType<typeof loadOffline>) {
  if (!catalog.version || !supportsDataComponents(catalog.version)) throw new PanelError('UNSUPPORTED_VERSION', '自定义物品需要受支持的 Java 版 1.21.5 或更新版本。')
  const { itemId, player, amount, enchantments, ...fields } = input.draft
  if (!items.some(item => item.id === itemId && canGive(item))) throw new PanelError('INVALID_INPUT', '请使用图鉴中非空气物品的完整注册表 ID。')
  const draft: CustomItemDraft = {
    ...initialDraft(player, String(amount)), ...fields,
    enchantments: (enchantments ?? []).map(({ id, level }) => ({ id, level: String(level) })),
  }
  let command: string
  try {
    command = buildCustomGiveCommand(itemId, draft)
  } catch (error) {
    throw new PanelError('INVALID_INPUT', error instanceof Error ? error.message : '物品参数无效。')
  }
  const bytes = commandByteLength(command)
  const warnings = enchantmentWarnings(itemId, draft, catalog.version)
  const blockReasons: string[] = []
  if (bytes > COMMAND_LIMIT_BYTES) {
    const message = `命令超出 ${bytes - COMMAND_LIMIT_BYTES} 字节，请缩短名称、描述或减少附魔。`
    warnings.push(message)
    blockReasons.push(message)
  }
  return { ...catalog, command, bytes, limitBytes: COMMAND_LIMIT_BYTES, warnings, blockReasons }
}

async function prepare(input: Input, client?: Client, confirmation = false) {
  const id = input.serverId
  const data = build(input, client && id ? await catalogFor(client, id) : loadOffline())
  const reasons = data.blockReasons
  if (!client || !id?.startsWith('native:')) reasons.push('仅指定原生实例可发放。')
  else if (!client.delivery) reasons.push('当前登录未启用物品发放。')
  else if (!confirmation) reasons.push('宿主不支持人工确认，请在交互终端重新预览。')
  else if (!reasons.length) {
    const user = await who(client)
    const row = await status(client, id)
    const block = deliveryBlock(row, data.version)
    if (user.role !== 'admin') reasons.push('仅管理员可发放。')
    if (block) reasons.push(block)
    if (!reasons.length) return { data, snapshot: { user, instanceName: row.name, input, data } }
  }
  return { data }
}

type Snapshot = NonNullable<Awaited<ReturnType<typeof prepare>>['snapshot']>
function confirmationText({ user, instanceName, input, data }: Snapshot) {
  const { player, itemId, amount } = input.draft
  // Keep untrusted names and item text on their own lines, without terminal or bidi controls.
  const display = (s: string) => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, c => `\\u{${c.codePointAt(0)!.toString(16)}}`)
  return [
    `面板：${user.origin} (${user.profile})`, `用户：${display(user.username)} (#${user.id})`,
    `实例：${input.serverId} · Java ${data.version} · ${display(instanceName)}`,
    `玩家：${player} · 物品：${itemId} × ${amount}`, `警告：${data.warnings.join('；') || '无'}`,
    `命令 (${data.bytes}/${COMMAND_LIMIT_BYTES} 字节)：${display(data.command)}`,
  ].join('\n')
}

async function preview(connect: Connect, input: Input, delivery?: Delivery) {
  const client = input.serverId ? await connect() : undefined
  const { data, snapshot } = await prepare(input, client, !!delivery)
  const ticket = snapshot && delivery && client?.delivery ? await issue(delivery.store, client.delivery.key, snapshot) : undefined
  return success({ ...data, canDeliver: !!ticket, ...ticket })
}

const giveInput = z.strictObject({ previewId })
async function give(connect: Connect, id: string, delivery?: Delivery) {
  if (!delivery) return failure('需要交互式人工确认。', 'CONFIRMATION_REQUIRED')
  const first = await connect()
  if (!first.delivery) return failure('当前登录未启用物品发放。', 'FORBIDDEN')
  const { key } = first.delivery
  const { expiresAt, snapshot } = await claim(delivery.store, key, id)
  // Only authenticated records created by prepare() reach this point.
  const saved = snapshot as Snapshot
  const { profile, username, origin } = saved.user
  if (!isDeepStrictEqual(first.binding, { profile, username, origin })) throw stale()
  const cancelled = () => failure('确认已取消或超时，未提交。', 'CANCELLED')
  const timeout = AbortSignal.timeout(Math.max(1, Math.min(60_000, expiresAt - Date.now())))
  const signal = delivery.signal ? AbortSignal.any([timeout, delivery.signal]) : timeout
  try {
    if (signal.aborted || await delivery.confirm(confirmationText(saved), signal) !== true || signal.aborted) return cancelled()
  } catch { return cancelled() }

  // Re-read the profile and panel, never submit a command taken from storage or tool arguments.
  let current: Client, rebuilt: Awaited<ReturnType<typeof prepare>>
  try {
    current = await connect()
    if (current.delivery?.key !== key || !isDeepStrictEqual(current.binding, first.binding)) throw stale()
    rebuilt = await prepare(previewInput.parse(saved.input), current, true)
    if (!rebuilt.snapshot || !isDeepStrictEqual(rebuilt.snapshot, saved)) throw stale()
    const latest = await connect()
    if (latest.delivery?.key !== key || !isDeepStrictEqual(latest.binding, first.binding)) throw stale()
  } catch { throw stale() }
  if (Date.now() >= expiresAt) throw stale()
  if (signal.aborted) return cancelled()
  await current.delivery.submit(rebuilt.data.serverId!, rebuilt.data.command)
  return success({ message: '命令已发送，请在实例终端核对' })
}

export function itemTools(connect: Connect, delivery?: Delivery) {
  return {
    mcman_item_search: tool('搜索指定实例图鉴；省略 serverId 使用内置 Java 26.3。', searchInput, args => search(connect, args)),
    mcman_item_preview: tool('按实例或内置图鉴生成 give 命令，不发放。', previewInput, args => preview(connect, args, delivery)),
    mcman_item_give: tool('仅用户明确要求发放时使用；需要本会话预览和人工确认，不可重试。', giveInput, args => give(connect, args.previewId, delivery)),
  }
}

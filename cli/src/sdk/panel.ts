import { z } from 'zod'
import { supportsDataComponents } from '../../../shared/item-core/customItem'
import { identity, authRequired } from './http'
import type { Connect } from './profiles'
import { PanelError, safeError, success, tool, type Result, type Warning } from './result'

type Client = Awaited<ReturnType<Connect>>
const nativeId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/)
export const serverId = z.string().regex(/^(native:[a-z0-9][a-z0-9-]{0,47}|mcsm:[1-9][0-9]{0,15})$/)
  .refine(id => !id.startsWith('mcsm:') || Number.isSafeInteger(Number(id.slice(5))))
const empty = z.strictObject({})
const target = z.strictObject({ serverId })
const paging = { offset: z.int().nonnegative().default(0), limit: z.int().min(1).max(50).default(50) }
const native = z.object({ id: nativeId, name: z.string(), version: z.string().nullish(), state: z.string(),
  ready: z.boolean(), recovery_required: z.boolean() })
const remote = z.object({ id: z.int().positive(), name: z.string(), reported_version: z.string().nullish(), last_status: z.string().nullable() })
const detail = remote.extend({ remote_status: z.string().nullish(), remote_error_code: z.string().regex(/^[A-Z0-9_]{1,64}$/).nullish() })
const roster = z.object({ server_id: z.int().optional(), refreshed: z.boolean(), players: z.array(z.string()),
  online_count: z.int().nonnegative().nullable(), max_players: z.int().nonnegative().nullable(), message: z.string().nullish() })
const options = z.object({
  preparation: z.enum(['pending', 'failed']).nullish(), available: z.boolean(), version: z.string().nullish(),
  items: z.array(z.object({ id: z.string(), name_zh: z.string().nullish(), name_en: z.string().nullish(), aliases: z.array(z.string()).nullish() })).optional(),
})
function instance(id: string) {
  const [provider, raw] = serverId.parse(id).split(':')
  const root = provider === 'native' ? '/runtime/instances' : '/servers'
  return { provider, base: `${root}/${encodeURIComponent(raw)}` }
}
export async function catalogFor(client: Client, id: string) {
  const { provider, base } = instance(id)
  const data = await client.get(base + (provider === 'native' ? '/catalog' : '/tools/options'), options)
  if (data.preparation === 'pending') throw new PanelError('CATALOG_PENDING', '实例图鉴准备中，请间隔 4 秒重查，最多 3 次。')
  if (data.preparation === 'failed') throw new PanelError('SOURCE_UNAVAILABLE', '实例图鉴准备失败，请检查版本资源及面板日志。')
  if (!data.available || !data.items?.length) throw new PanelError('SOURCE_UNAVAILABLE', '实例图鉴不可用，请检查实例版本及图鉴资源。')
  return { items: data.items, catalog: { catalogSource: provider, version: data.version ?? null, serverId: id } }
}
function nativeRow(row: z.infer<typeof native>) {
  return { ...row, id: `native:${row.id}`, provider: 'native', status: row.state, statusSource: 'live' }
}
const states = new Map([['-1','busy'], ['0','stopped'], ['1','stopping'], ['2','starting'], ['3','running']])
function remoteRow(row: z.infer<typeof remote>) {
  return { id: `mcsm:${row.id}`, provider: 'mcsm', name: row.name, version: row.reported_version,
    last_status: row.last_status, status: states.get(row.last_status ?? '') ?? 'unknown', statusSource: 'last_known' }
}
export async function status(client: Client, id: string) {
  const { provider, base } = instance(id)
  const mismatch = new PanelError('SOURCE_UNAVAILABLE', '面板返回的实例 ID 不匹配。')
  if (provider === 'native') {
    const row = nativeRow(await client.get(base, native))
    if (row.id !== id) throw mismatch
    return row
  }
  const data = await client.get(base + '/status', detail)
  const row = remoteRow(data)
  if (row.id !== id) throw mismatch
  const live = !data.remote_error_code && !!data.remote_status
  return { ...row, remote_error_code: data.remote_error_code ?? null, remote_status: data.remote_status ?? null,
    status: live ? states.get(data.remote_status!) ?? 'unknown' : 'unknown', statusSource: live ? 'live' : 'unknown' }
}
async function servers(client: Client) {
  const results = await Promise.allSettled([
    client.get('/servers', z.array(remote)).then(rows => rows.map(remoteRow)),
    client.get('/runtime/instances', z.array(native)).then(rows => rows.map(nativeRow)),
  ])
  const warnings: Warning[] = []
  for (const [index, result] of results.entries()) {
    if (result.status === 'fulfilled') continue
    const { code, message } = safeError(result.reason)
    if (code === 'AUTH_REQUIRED') throw result.reason
    warnings.push({ source: index ? 'native' : 'mcsm', code, message: index && code === 'NOT_FOUND'
      ? '未找到原生实例接口，Runtime 可能未启用。' : message })
  }
  if (warnings.length === 2) {
    const denied = warnings.find(w => w.code === 'FORBIDDEN')
    throw new PanelError(denied?.code ?? 'SOURCE_UNAVAILABLE', warnings.map(w => `${w.source}: ${w.message}`).join('；'))
  }
  const [a, b] = results
  return { rows: [...(a.status === 'fulfilled' ? a.value : []), ...(b.status === 'fulfilled' ? b.value : [])], warnings }
}
export function deliveryBlock(row: Awaited<ReturnType<typeof status>>, version: string | null) {
  if (!('ready' in row)) return '仅原生实例允许发放。'
  if (row.state !== 'running' || !row.ready || row.recovery_required) return '实例未运行就绪或需要恢复。'
  if (!version || row.version !== version) return '实例版本未知或与图鉴版本不一致。'
}
export async function who(client: Client) {
  const user = await client.get('/auth/me', identity)
  if (user.username !== client.binding.username) throw authRequired()
  return { ...client.binding, ...user }
}
export function panelTools(connect: Connect, confirmationAvailable = false) {
  return {
    mcman_auth_status: tool('当前面板及公开身份。', empty, async () => success(await who(await connect()))),
    mcman_health: tool('面板与数据库健康（不是游戏在线状态）。', empty, async () =>
      success(await (await connect()).get('/health', z.object({ status: z.string(), database: z.string() })))),
    mcman_server_list: tool('分页列出实例；节点状态仅为历史值。', z.strictObject(paging), async ({ offset, limit }) => {
      const { rows, warnings } = await servers(await connect())
      return { ...success(rows.slice(offset, offset + limit), warnings), total: rows.length, offset, limit }
    }),
    mcman_server_status: tool('刷新 native:原生ID 或 mcsm:面板数字ID 的状态。', target, async ({ serverId }) => {
      const row = await status(await connect(), serverId)
      return success(row, row.statusSource === 'unknown' ? [{ source: 'mcsm', code: 'SOURCE_UNAVAILABLE', message: '实时状态刷新失败，不能用历史值推断。' }] : [])
    }),
    mcman_player_list: tool('分页查询玩家；未刷新或人数未知不能推断无人在线。', target.extend(paging), async ({ serverId, offset, limit }) => {
      const { base } = instance(serverId)
      const data = await (await connect()).get(base + '/players', roster)
      if (data.server_id !== undefined && `mcsm:${data.server_id}` !== serverId) throw new PanelError('SOURCE_UNAVAILABLE', '玩家列表实例不匹配。')
      return success({ ...data, serverId, players: data.players.slice(offset, offset + limit), offset, limit, total: data.players.length },
        !data.refreshed || data.online_count === null ? [{ source: serverId, code: 'NOT_READY', message: '未取得可靠的实时人数或名单。' }] : [])
    }),
    mcman_capabilities: tool('核对角色、实例来源和图鉴能力；不发放。', target.partial(), async ({ serverId }): Promise<Result> => {
      const client = await connect()
      const { role } = await who(client)
      const common = { role, itemGiveEnabled: !!client.delivery, canDeliver: false, offlinePreview: true, playerList: 'unknown', itemPreview: 'unknown' }
      if (!serverId) {
        const { warnings } = await servers(client)
        const available = (source: string) => {
          const warning = warnings.find(w => w.source === source)
          return warning ? warning.code === 'RUNTIME_DISABLED' || warning.code === 'FORBIDDEN' ? false : 'unknown' : true
        }
        return success({ ...common, nativeList: available('native'), mcsmList: available('mcsm') }, warnings)
      }
      const row = await status(client, serverId)
      let canDeliver = false
      const warnings: Warning[] = []
      let itemPreview: boolean | 'unknown' = 'unknown'
      try {
        const { catalog } = await catalogFor(client, serverId)
        itemPreview = supportsDataComponents(catalog.version ?? undefined)
        canDeliver = confirmationAvailable && !!client.delivery && role === 'admin' && itemPreview &&
          !deliveryBlock(row, catalog.version)
      } catch (error) {
        const { code, message } = safeError(error)
        if (code === 'AUTH_REQUIRED' || code === 'FORBIDDEN') throw error
        warnings.push({ source: serverId, code, message })
      }
      return success({ ...common, canDeliver, instance: row, itemPreview }, warnings)
    }),
  }
}

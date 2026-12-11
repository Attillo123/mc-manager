import { ConsoleCoordinator, parsePlayers, parseWhitelist, whitelistEnabled, type QueryTransport } from './console-query.js'
import { loadRules, requireRule, buildRule, parseRule } from './game-rules.js'
import { PanelError } from './panel.js'
import { HttpFailure } from './users.js'
export type SharedContext = {
  identity: readonly [string, string, string]
  status: string; version: string | null; cachedVersion: string | null
  currentPlayers: number | null; maxPlayers: number | null
  transport: QueryTransport
  readFile(target: '/server.properties' | '/whitelist.json'): Promise<string>
}
const player = (name: string): string => {
  if (!/^[A-Za-z0-9_]{3,16}(?![\s\S])/.test(name)) throw new Error('玩家名称必须是 3-16 位字母、数字或下划线')
  return name
}
const running = (context: SharedContext) => {
  if (context.status !== '3') throw new HttpFailure(409, { code: 'SERVER_NOT_RUNNING', message: '服务器未运行，请启动并等待 Minecraft 就绪。' })
}
const result = (command: string, message: string, output: string | null = null) => ({ success: true, command, output, message })
// One service object per owned module. The startup singleton is required before
// exposing these methods; every read and write joins the same console window.
export class SharedGame {
  constructor(private coordinator = new ConsoleCoordinator(), private timeoutMs = 6000, private intervalMs = 300) {}
  private query<T>(context: SharedContext, command: string, parser: (line: string) => T | null) {
    return this.coordinator.query(context.identity, context.transport, command, parser, this.timeoutMs, this.intervalMs)
  }
  async players(id: number, context: SharedContext) {
    const empty = { server_id: id, players: [], online_count: null as number | null, max_players: context.maxPlayers, refreshed: false, message: '服务器未运行，在线名单不可用。' as string | null }
    if (context.status !== '3') return empty
    const value = await this.coordinator.query(context.identity, context.transport, 'list', line => parsePlayers([line]), this.timeoutMs, this.intervalMs, { wholeRequest: true })
    return value ? { server_id: id, players: value.players, online_count: value.count, max_players: value.maximum, refreshed: true, message: null } : { ...empty, online_count: context.currentPlayers, message: '尚未获取本次 list 查询结果；可能仍在启动、日志格式不受支持或输出延迟，请稍后刷新。' }
  }
  async locate(context: SharedContext, command: string, resource: string) {
    if (context.status !== '3') throw new HttpFailure(409, { code: 'SERVER_NOT_RUNNING', message: '服务器未处于运行状态，请启动并等待 Minecraft 就绪。' })
    let output: string | null
    // Only post-delivery log errors become the original output=null. Baseline
    // and command failures propagate and never trigger another delivery.
    let delivered = false
    const transport: QueryTransport = {
      outputLog: signal => context.transport.outputLog(signal),
      async send(value) { await context.transport.send(value); delivered = true },
    }
    try {
      const escaped = resource.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&')
      const target = new RegExp('(?:^|[^a-z0-9_./:-])' + escaped + '(?![a-z0-9_./:-])')
      output = await this.coordinator.query(context.identity, transport, command, line => /^(?:The nearest .+ is at .+|Could not find .+)(?![\s\S])/.test(line) && target.test(line.split(' is at ')[0]) ? [...line].slice(0, 1000).join('') : null, this.timeoutMs, this.intervalMs, { oldestFirst: true })
    } catch (error) { if (!delivered || !(error instanceof PanelError)) throw error; output = null }
    return result(command, '命令已发送；Minecraft 执行结果请以服务器输出为准。' + (output === null ? '暂未获取查询结果，请在 MCSManager 控制台查看，避免重复提交。' : ''), output)
  }
  async rules(context: SharedContext) { return loadRules(context.version || (context.status === '0' ? context.cachedVersion : null)) }
  async currentRule(context: SharedContext, name: string) {
    running(context)
    let rule
    try { rule = requireRule(await loadRules(context.version), name) }
    catch (error) { if (error instanceof HttpFailure) throw error; throw new HttpFailure(422, { code: 'INVALID_RULE', message: (error as Error).message }) }
    const value = await this.query(context, 'gamerule ' + rule.name, line => parseRule(line, rule))
    return { name: rule.name, value, refreshed: value !== null, message: value !== null ? null : '未获取本次规则查询结果；输出可能已关闭、格式不受支持或仍在启动。' }
  }
  async setRule(context: SharedContext, name: string, value: unknown, floatToken = false) {
    running(context)
    let command: string
    try { command = buildRule(requireRule(await loadRules(context.version), name), value, floatToken) }
    catch (error) { if (error instanceof HttpFailure) throw error; throw new HttpFailure(422, { code: 'INVALID_RULE_VALUE', message: (error as Error).message }) }
    await this.coordinator.exclusive(context.identity, () => context.transport.send(command))
    return result(command, '规则修改命令已发送，请重新查询确认当前值。')
  }
  async whitelist(id: number, context: SharedContext) {
    const snapshot = { server_id: id, enabled: null as boolean | null, status_source: null as string | null, players: [] as string[], members_refreshed: false, members_source: null as string | null, message: null as string | null }
    const messages: string[] = []
    try { snapshot.enabled = whitelistEnabled(await context.readFile('/server.properties')); snapshot.status_source = snapshot.enabled === null ? null : 'server.properties' }
    catch (error) { if (!(error instanceof PanelError)) throw error; messages.push('无法读取白名单配置开关。') }
    if (snapshot.enabled === null) messages.push('白名单开关未知；不能据此判断为关闭。')
    try {
      let players: string[] | null = null
      if (context.status === '3') { players = await this.query(context, 'whitelist list', parseWhitelist); snapshot.members_source = players === null ? null : 'console' }
      else if (context.status === '0') {
        const rows: unknown = JSON.parse(await context.readFile('/whitelist.json'))
        if (!Array.isArray(rows)) throw new Error('Invalid whitelist')
        players = rows.map(row => { if (!row || typeof row.name !== 'string') throw new Error('Invalid member'); return player(row.name) })
        if (new Set(players).size !== players.length) throw new Error('Duplicate member')
        snapshot.members_source = 'whitelist.json'
        messages.push('实例已停止，显示磁盘中的白名单成员。')
      }
      if (players !== null) { snapshot.players = players; snapshot.members_refreshed = true }
      else messages.push('未获取本次白名单成员，可能仍在启动、输出被关闭或格式不受支持。')
    } catch { messages.push('无法读取白名单成员，请检查实例状态和文件/日志访问权限。') }
    snapshot.message = messages.join(' ') || null
    return snapshot
  }
  async changeWhitelist(context: SharedContext, action: 'on' | 'off' | 'reload' | 'add' | 'remove', name?: string) {
    running(context)
    if (!['on', 'off', 'reload', 'add', 'remove'].includes(action)) throw new Error('Unsupported whitelist action')
    let command: string
    try { command = 'whitelist ' + action + (name !== undefined ? ' ' + player(name) : '') }
    catch (error) { throw new HttpFailure(422, { code: 'INVALID_PLAYER', message: (error as Error).message }) }
    await this.coordinator.exclusive(context.identity, () => context.transport.send(command))
    return result(command, '白名单命令已发送，请刷新并核对服务器输出。')
  }
}

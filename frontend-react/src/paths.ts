// Accept only the implemented React destinations. No external URLs, login loops,
// encoded separators, backslashes, or unmigrated paths are forwarded to a router.
export function safeRedirect(value: string | null): string {
  if (!value || [...value].some(character => character === '\\' || character === '%' || character.charCodeAt(0) <= 0x20)) return '/react/servers'
  if (/^\/(?:dashboard|nodes|servers(?:\/[1-9]\d*)?|players|tools|catalog|item-generator|gamerules|whitelist|backups|native-runtime(?:\/[a-z0-9][a-z0-9-]{0,47})?)(?:\?[^#]*)?$/.test(value)) return `/react${value}`
  return /^\/react\/(?:dashboard|nodes|servers(?:\/[1-9]\d*)?|players|tools|catalog|item-generator|gamerules|whitelist|backups|native-runtime(?:\/[a-z0-9][a-z0-9-]{0,47})?)(?:\?[^#]*)?$/.test(value) ? value : '/react/servers'
}
export const vuePath = (path: string, id?: string) => `${path}${id ? `?server=${encodeURIComponent(id)}` : ''}`
export function statusText(status: string | null | undefined): string {
  return ({ '-1': '忙碌', '0': '已停止', '1': '停止中', '2': '启动中', '3': '运行中' } as Record<string, string>)[status ?? ''] || status || '未知'
}
export function players(value: number | null | undefined, maximum: number | null | undefined): string {
  if (value == null || value < 0) return '不可用'
  return maximum != null && maximum >= 0 ? `${value} / ${maximum}` : String(value)
}
export function bytes(value: number | null | undefined): string {
  if (value == null || value < 0) return '不可用'
  return value < 1024 * 1024 ? `${Math.round(value / 1024)} KB` : `${(value / 1024 / 1024).toFixed(1)} MB`
}

export const nativeTabs = {
  overview: '概览', console: '终端', files: '文件管理', players: '玩家',
  tools: '管理工具', gamerules: '世界规则', whitelist: '白名单', backups: '备份',
} as const
export type NativeTab = keyof typeof nativeTabs
export function nativeTab(value: string | null): NativeTab {
  if (value === 'catalog') return 'tools'
  return value && Object.hasOwn(nativeTabs, value) ? value as NativeTab : 'overview'
}
export function nativePath(id: string, tab: NativeTab = 'overview') {
  return `/native-runtime/${encodeURIComponent(id)}${tab === 'overview' ? '' : `?tab=${tab}`}`
}
export function nativeStatus(state: string) {
  const labels: Record<string, string> = { stopped: '已停止', starting: '启动中', running: '运行中', stopping: '停止中', failed: '失败', 'recovery-required': '需要恢复' }
  return labels[state] ?? '未知'
}

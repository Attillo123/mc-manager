// Accept only the implemented React destinations. No external URLs, login loops,
// encoded separators, backslashes, or unmigrated paths are forwarded to a router.
export function safeRedirect(value: string | null): string {
  if (!value || [...value].some(character => character === '\\' || character === '%' || character.charCodeAt(0) <= 0x20)) return '/react/servers'
  if (/^\/(?:dashboard|nodes|servers(?:\/[1-9]\d*)?|players|tools|catalog|gamerules|whitelist|backups|native-runtime)(?:\?[^#]*)?$/.test(value)) return `/react${value}`
  return /^\/react\/(?:dashboard|nodes|servers(?:\/[1-9]\d*)?|players|tools|catalog|gamerules|whitelist|backups|native-runtime)(?:\?[^#]*)?$/.test(value) ? value : '/react/servers'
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

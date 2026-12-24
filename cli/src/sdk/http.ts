import { z } from 'zod'
import { COMMAND_LIMIT_BYTES, commandByteLength } from '../../../shared/item-core/customItem'
import { PanelError } from './result'

export function normalizeOrigin(raw: string) {
  const url = URL.parse(raw)
  const local = url && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (!url || !/^https?:\/\/[^/?#@\\\s]+\/?$/i.test(raw) || url.username || url.password ||
      (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    throw new PanelError('INVALID_INPUT', '请输入 HTTPS 面板根地址；仅本机回环开发允许 HTTP。')
  }
  return url.origin
}

const cookieName = 'mc_manager_session'
export const sessionSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9._~+/-]+=*$/), expiresAt: z.int().positive(), deliveryKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional() })
export type Session = z.infer<typeof sessionSchema>
export const authRequired = () => new PanelError('AUTH_REQUIRED', '请在终端使用 mcman login 登录或重新登录此 profile。')

function readCookie(headers: Headers): Session {
  const cookies = headers.getSetCookie().filter(value => value.startsWith(cookieName + '='))
  if (cookies.length !== 1) throw authRequired()
  const [pair, ...attributes] = cookies[0].split(';').map(s => s.trim())
  const age = attributes.find(s => /^max-age=/i.test(s))?.slice(8)
  const expires = attributes.find(s => /^expires=/i.test(s))?.slice(8)
  const expiresAt = age === undefined ? Date.parse(expires ?? '') : Date.now() + Number(age) * 1000
  const parsed = sessionSchema.safeParse({ token: pair.slice(cookieName.length + 1), expiresAt })
  if (!parsed.success || expiresAt <= Date.now()) throw authRequired()
  return parsed.data
}

async function check(response: Response) {
  if (response.status === 401) throw authRequired()
  if (response.status === 403) throw new PanelError('FORBIDDEN', '当前账号没有此权限。')
  if (response.status === 404) throw new PanelError('NOT_FOUND', '未找到实例或面板接口。')
  const body = await response.json().catch(() => null)
  const errorCode = z.object({ code: z.string() })
  const code = errorCode.safeParse(body).data?.code ?? z.object({ detail: errorCode }).safeParse(body).data?.detail.code
  if (code === 'RUNTIME_DISABLED') throw new PanelError(code, '面板未启用原生 Runtime。')
  if (code === 'NOT_READY' || response.status === 409) throw new PanelError('NOT_READY', '实例尚未就绪，请稍后刷新。')
  if (code === 'TIMEOUT' || [408, 504].includes(response.status)) throw timeout()
  if ([400, 422].includes(response.status)) throw new PanelError('INVALID_INPUT', '面板拒绝了请求参数，请检查输入。')
  throw new PanelError('SOURCE_UNAVAILABLE', '面板接口暂时不可用，请检查面板地址和服务状态。')
}
const uncertain = () => new PanelError('DELIVERY_UNKNOWN', '提交结果未知，请先在实例终端人工核对，不要重发。')
const timeout = () => new PanelError('TIMEOUT', '面板请求超时，请稍后重试。')

export const identity = z.object({ id: z.int().positive(), username: z.string().min(1).max(64), role: z.enum(['admin', 'viewer']), is_active: z.literal(true) })
export function http(address: string, timeoutMs = 12000) {
  const origin = normalizeOrigin(address)
  async function request(path: string, session?: Session, payload?: { username: string; password: string } | { command: string; confirm: true }) {
    if (session && session.expiresAt <= Date.now()) throw authRequired()
    const signal = AbortSignal.timeout(timeoutMs)
    try {
      const response = await fetch(`${origin}/api/v1${path}`, {
        method: payload || path === '/auth/logout' ? 'POST' : 'GET', redirect: 'error', signal,
        headers: {
          ...(payload && { 'Content-Type': 'application/json' }),
          ...(session && { Cookie: `${cookieName}=${session.token}` }),
        },
        body: payload ? JSON.stringify(payload) : undefined,
      })
      if (payload && 'command' in payload && (response.status >= 500 || response.status === 408)) throw uncertain()
      if (!response.ok) await check(response)
      return { headers: response.headers, data: response.status === 204 ? null : await response.json() as unknown }
    } catch (e) {
      if (signal.aborted) throw timeout()
      if (e instanceof PanelError) throw e
      throw new PanelError('SOURCE_UNAVAILABLE', '无法连接面板或响应无效，请检查地址、证书和网络（不跟随重定向）。')
    }
  }
  return {
    async login(username: string, password: string) {
      const { headers } = await request('/auth/login', undefined, { username, password })
      return readCookie(headers)
    },
    logout: (session: Session) => request('/auth/logout', session),
    async submitGive(session: Session, serverId: string, command: string) {
      if (!session.deliveryKey || !/^native:[a-z0-9][a-z0-9-]{0,47}$/.test(serverId) ||
          !command.startsWith('give ') || /[\x00-\x1f\x7f]/.test(command) || commandByteLength(command) > COMMAND_LIMIT_BYTES) {
        throw new PanelError('INVALID_INPUT', '目标或命令不符合发放要求。')
      }
      try {
        const receipt = await request(`/runtime/instances/${serverId.slice(7)}/command`, session, { command, confirm: true })
        if (z.object({ success: z.literal(true) }).safeParse(receipt.data).success) return
      } catch (error) {
        if (error instanceof PanelError && ['AUTH_REQUIRED', 'FORBIDDEN', 'NOT_FOUND', 'INVALID_INPUT', 'NOT_READY', 'RUNTIME_DISABLED'].includes(error.code)) throw error
      }
      throw uncertain()
    },
    async get<T>(session: Session, path: string, schema: z.ZodType<T>) {
      return schema.parse((await request(path, session)).data)
    },
  }
}

import { z } from 'zod'

export const exits = {
  INVALID_INPUT: 2, UNSUPPORTED_VERSION: 2, AUTH_REQUIRED: 3, FORBIDDEN: 4,
  NOT_FOUND: 5, NOT_READY: 5, CATALOG_PENDING: 5,
  SOURCE_UNAVAILABLE: 6, TIMEOUT: 6, RUNTIME_DISABLED: 6, STORAGE_UNAVAILABLE: 6,
  CONFIRMATION_REQUIRED: 7, PREVIEW_STALE: 7, CANCELLED: 7, DELIVERY_UNKNOWN: 8,
}
export type Code = keyof typeof exits
export type Warning = { source: string; code: Code; message: string }
export type Result<T = unknown> = { ok: true; data: T; partial?: boolean; warnings?: Warning[] }
  | { ok: false; error: { code: Code; message: string; retryable: boolean } }

export function success<T>(data: T, warnings: Warning[] = []) {
  return { ok: true as const, data, ...(warnings.length ? { partial: true, warnings } : {}) }
}
export function failure(message: string, code: Code = 'INVALID_INPUT') {
  return { ok: false as const, error: { code, message, retryable: ['TIMEOUT', 'SOURCE_UNAVAILABLE', 'CATALOG_PENDING', 'NOT_READY'].includes(code) } }
}
export class PanelError extends Error {
  constructor(readonly code: Code, message: string) { super(message) }
}
export function safeError(error: unknown) {
  return error instanceof PanelError ? error : new PanelError('SOURCE_UNAVAILABLE', '面板响应无效或暂时不可用。')
}
export async function execute<T>(operation: () => Promise<Result<T>>): Promise<Result<T>> {
  try { return await operation() } catch (error) {
    const { message, code } = safeError(error)
    return failure(message, code)
  }
}

// Identical validation and error boundary for CLI and MCP. Never echo unknown arguments.
export function tool<S extends z.ZodObject, T>(description: string, schema: S, handler: (args: z.output<S>) => Promise<Result<T>>) {
  return { description, schema, run: (input: unknown) => execute<T>(async () => {
    const parsed = schema.safeParse(input, { error: z.locales.zhCN().localeError })
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      const reason = issue.code === 'unrecognized_keys' ? '含未知字段' : issue.message
      return failure(`${issue.path.join('.') || 'arguments'} 参数无效：${reason}`)
    }
    return handler(parsed.data)
  }) }
}

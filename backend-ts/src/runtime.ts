export type RuntimeProviderKind = 'mcsmanager' | 'native-java'

export type RuntimeCapability =
  | 'instances.read'
  | 'lifecycle.start'
  | 'lifecycle.stop'
  | 'lifecycle.restart'
  | 'lifecycle.save'
  | 'console.command'
  | 'logs.read'
  | 'players.read'
  | 'world.rules.read'
  | 'world.rules.write'
  | 'whitelist.read'
  | 'whitelist.write'
  | 'backup.create'
  | 'backup.read'
  | 'backup.restore'

export type RuntimeInstanceState =
  | 'unknown'
  | 'stopped'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'failed'
  | 'recovery-required'

export interface RuntimeProvider {
  readonly id: string
  readonly kind: RuntimeProviderKind
  readonly displayName: string
  readonly protocolVersion: 1
  readonly capabilities: readonly RuntimeCapability[]
  readonly platform?: string
}

export interface RuntimeInstanceRef {
  readonly id: string
  readonly providerId: string
  readonly name: string
  readonly version: string | null
}

export interface RuntimeInstance {
  readonly ref: RuntimeInstanceRef
  readonly state: RuntimeInstanceState
  readonly ready: boolean
  readonly pid: number | null
  readonly playersOnline: number | null
  readonly lastError: RuntimeErrorInfo | null
}

export type RuntimeAction = 'start' | 'stop' | 'restart' | 'save' | 'command'

export interface RuntimeActionRequest {
  readonly requestId: string
  readonly instanceId: string
  readonly action: RuntimeAction
  readonly command?: string
  readonly confirmation: boolean
}

export type RuntimeActionStatus = 'accepted' | 'completed' | 'rejected' | 'unknown'

export interface RuntimeActionResult {
  readonly requestId: string
  readonly status: RuntimeActionStatus
  readonly state: RuntimeInstanceState
  readonly message: string
}

export interface RuntimeLogQuery {
  readonly epoch: string | null
  readonly cursor: number
  readonly limit: number
}

export interface RuntimeLogLine {
  readonly sequence: number
  readonly text: string
}

export interface RuntimeLogPage {
  readonly epoch: string
  readonly nextCursor: number
  readonly truncated: boolean
  readonly lines: readonly RuntimeLogLine[]
}

export type RuntimeErrorCode =
  | 'INVALID_REQUEST'
  | 'NOT_FOUND'
  | 'UNAVAILABLE'
  | 'UNAUTHORIZED'
  | 'UNSUPPORTED'
  | 'BUSY'
  | 'TIMEOUT'
  | 'RESULT_UNKNOWN'
  | 'CONFLICT'
  | 'INTERNAL'

export interface RuntimeErrorInfo {
  readonly code: RuntimeErrorCode
  readonly message: string
  readonly retryable: boolean
}

export class RuntimeError extends Error {
  readonly info: RuntimeErrorInfo

  constructor(info: RuntimeErrorInfo) {
    super(info.message)
    this.name = 'RuntimeError'
    this.info = info
  }
}

export interface RuntimeAdapter {
  provider(signal?: AbortSignal): Promise<RuntimeProvider>
  listInstances(signal?: AbortSignal): Promise<readonly RuntimeInstance[]>
  getInstance(instanceId: string, signal?: AbortSignal): Promise<RuntimeInstance>
  execute(request: RuntimeActionRequest, signal?: AbortSignal): Promise<RuntimeActionResult>
  logs(instanceId: string, query: RuntimeLogQuery, signal?: AbortSignal): Promise<RuntimeLogPage>
  close(): Promise<void>
}

export function supports(provider: RuntimeProvider, capability: RuntimeCapability): boolean {
  return provider.capabilities.includes(capability)
}

export function requireCapability(provider: RuntimeProvider, capability: RuntimeCapability): void {
  if (!supports(provider, capability)) {
    throw new RuntimeError({
      code: 'UNSUPPORTED',
      message: `${provider.displayName} does not support ${capability}`,
      retryable: false,
    })
  }
}

export function actionCapability(action: RuntimeAction): RuntimeCapability {
  if (action === 'command') return 'console.command'
  return `lifecycle.${action}` as RuntimeCapability
}

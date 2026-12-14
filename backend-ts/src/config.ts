export interface Config {
  databaseUrl: string
  authUrl: string
  authTimeoutMs: number
  allowedOrigins: string[]
  host: string
  port: number
  auth?: import('./users.js').AuthSettings
  nodes?: { databaseUrl: string; key: Buffer }
  lifecycle?: boolean
  catalog?: boolean
  commands?: boolean
  sharedGame?: boolean
  backups?: boolean
  nativeRuntime?: { url: string; token: string }
}
import { fernetKey } from './fernet.js'
function bounded(value: string | undefined, fallback: number, minimum: number, maximum: number) {
  const number = value === undefined ? fallback : Number(value)
  if (!Number.isInteger(number) || number < minimum || number > maximum) throw new Error('Invalid numeric configuration')
  return number
}
function cookieSecure(value: string | undefined, production: boolean) {
  if (value === undefined) return production
  const normalized = value.toLowerCase()
  if (['1', 'true', 't', 'on', 'yes', 'y'].includes(normalized)) return true
  if (['0', 'false', 'f', 'off', 'no', 'n'].includes(normalized) && !production) return false
  throw new Error('Invalid session cookie configuration')
}
export function config(env: NodeJS.ProcessEnv = process.env): Config {
  const database = new URL(env.PILOT_DATABASE_URL || '')
  if (!['postgres:', 'postgresql:'].includes(database.protocol)) throw new Error('PostgreSQL is required')
  const origin = new URL(env.FASTAPI_ORIGIN || 'http://backend:8000')
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('FASTAPI_ORIGIN must be a trusted server-configured origin')
  }
  const origins = env.BACKEND_CORS_ORIGINS || 'http://127.0.0.1:5173,http://localhost:5173'
  const allowedOrigins: unknown = origins.trim().startsWith('[') ? JSON.parse(origins) : origins.split(',').map(value => value.trim()).filter(Boolean)
  if (!Array.isArray(allowedOrigins) || allowedOrigins.some(value => typeof value !== 'string' || value === '*' || new URL(value).origin !== value)) throw new Error('Invalid allowed origins')
  const authEnabled = env.AUTH_USERS_OWNER === 'typescript'
  if (env.AUTH_USERS_OWNER && !['typescript', 'python'].includes(env.AUTH_USERS_OWNER)) throw new Error('Invalid auth/users owner')
  const secret = env.APP_SECRET_KEY ?? 'change-me-development-secret-key-32'
  if (env.NODES_OWNER && !['typescript', 'python'].includes(env.NODES_OWNER)) throw new Error('Invalid nodes owner')
  const nodesEnabled = env.NODES_OWNER === 'typescript'
  if (env.LIFECYCLE_OWNER && !['typescript', 'python'].includes(env.LIFECYCLE_OWNER)) throw new Error('Invalid lifecycle owner')
  const lifecycle = env.LIFECYCLE_OWNER === 'typescript'
  if (env.CATALOG_OWNER && !['typescript', 'python'].includes(env.CATALOG_OWNER)) throw new Error('Invalid catalog owner')
  const catalog = env.CATALOG_OWNER === 'typescript'
  if(env.COMMANDS_OWNER && !['typescript','python'].includes(env.COMMANDS_OWNER)) throw new Error('Invalid commands owner')
  const commands=env.COMMANDS_OWNER==='typescript'
  if (env.SHARED_GAME_OWNER && !['python','typescript'].includes(env.SHARED_GAME_OWNER)) throw new Error('Invalid shared game owner')
  const sharedGame = env.SHARED_GAME_OWNER === 'typescript'
  if (env.BACKUPS_OWNER && !['python', 'typescript'].includes(env.BACKUPS_OWNER)) throw new Error('Invalid backups owner')
  const backups = env.BACKUPS_OWNER === 'typescript'
  if (sharedGame && !nodesEnabled) throw new Error('Shared game requires TypeScript nodes and auth')
  if(commands&&!nodesEnabled) throw new Error('Commands require TypeScript nodes and auth')
  if (catalog && !nodesEnabled) throw new Error('Catalog requires TypeScript nodes and shared auth')
  if (lifecycle && !nodesEnabled) throw new Error('Lifecycle requires TypeScript nodes and shared auth')
  if (backups && !nodesEnabled) throw new Error('Backups require TypeScript nodes and shared auth')
  if (nodesEnabled && !authEnabled) throw new Error('Nodes requires the shared TypeScript auth module')
  let nodes: Config['nodes']
  if (nodesEnabled) {
    const url = new URL(env.NODES_DATABASE_URL || '')
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('PostgreSQL is required')
    if (url.host !== database.host || url.pathname !== database.pathname) throw new Error('Nodes and auth must use the same database')
    if (env.APP_ENV === 'production' && !env.APP_ENCRYPTION_KEY) throw new Error('Production encryption key required')
    nodes = { databaseUrl: url.href, key: fernetKey(secret, env.APP_ENCRYPTION_KEY) }
  }
  let nativeRuntime: Config['nativeRuntime']
  const nativeRuntimeUrl = env.NATIVE_RUNTIME_URL?.trim() || ''
  const nativeRuntimeToken = env.NATIVE_RUNTIME_TOKEN ?? ''
  if (nativeRuntimeUrl || nativeRuntimeToken) {
    if (!nativeRuntimeUrl || !nativeRuntimeToken) throw new Error('Native runtime URL and token must be configured together')
    const runtimeUrl = new URL(nativeRuntimeUrl)
    if (!['http:', 'https:'].includes(runtimeUrl.protocol) || runtimeUrl.username || runtimeUrl.password || runtimeUrl.pathname !== '/' || runtimeUrl.search || runtimeUrl.hash) throw new Error('Native runtime URL must be a trusted HTTP origin')
    if (nativeRuntimeToken.length < 32 || nativeRuntimeToken.trim() !== nativeRuntimeToken || /[\r\n]/.test(nativeRuntimeToken)) throw new Error('Native runtime token is invalid')
    if (!authEnabled) throw new Error('Native runtime requires TypeScript auth/users ownership')
    nativeRuntime = { url: runtimeUrl.href.replace(/\/+$/, ''), token: nativeRuntimeToken }
  }
  if (authEnabled && env.APP_ENV !== undefined && !['development', 'test', 'production'].includes(env.APP_ENV)) throw new Error('Invalid app environment')
  if (authEnabled && env.APP_ENV === 'production' && (secret.length < 32 || /^(change-me|replace-with)/.test(secret))) throw new Error('Invalid production session configuration')
  return {
    databaseUrl: database.href, authUrl: new URL('/api/v1/auth/me', origin).href,
    authTimeoutMs: bounded(env.AUTH_TIMEOUT_MS, 3000, 100, 10000), allowedOrigins,
    host: env.HOST || '127.0.0.1', port: bounded(env.PORT, 3000, 1, 65535),
    ...(nodes ? { nodes } : {}),
    ...(lifecycle ? { lifecycle: true } : {}),
    ...(catalog ? { catalog: true } : {}),
    ...(commands ? {commands:true} : {}),
    ...(sharedGame ? {sharedGame:true} : {}),
    ...(backups ? { backups: true } : {}),
    ...(nativeRuntime ? { nativeRuntime } : {}),
    ...(authEnabled ? { auth: { secret, secure: cookieSecure(env.SESSION_COOKIE_SECURE, env.APP_ENV === 'production'), minutes: bounded(env.ACCESS_TOKEN_EXPIRE_MINUTES, 480, 1, 1440), allowedOrigins } } : {}),
  }
}

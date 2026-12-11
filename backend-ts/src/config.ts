export interface Config {
  databaseUrl: string
  authUrl: string
  authTimeoutMs: number
  allowedOrigins: string[]
  host: string
  port: number
}
function bounded(value: string | undefined, fallback: number, minimum: number, maximum: number) {
  const number = value === undefined ? fallback : Number(value)
  if (!Number.isInteger(number) || number < minimum || number > maximum) throw new Error('Invalid numeric configuration')
  return number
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
  return {
    databaseUrl: database.href, authUrl: new URL('/api/v1/auth/me', origin).href,
    authTimeoutMs: bounded(env.AUTH_TIMEOUT_MS, 3000, 100, 10000), allowedOrigins,
    host: env.HOST || '127.0.0.1', port: bounded(env.PORT, 3000, 1, 65535),
  }
}

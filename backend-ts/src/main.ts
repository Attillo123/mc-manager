import { config } from './config.js'
import { database } from './database.js'
import { createApp } from './app.js'
import { initializeAdmin } from './users.js'
import { nodesDatabase } from './nodes-store.js'

async function main() {
  const settings = config()
  const store = database(settings.databaseUrl, !!settings.auth)
  const nodes = settings.nodes ? nodesDatabase(settings.nodes.databaseUrl, settings.nodes.key, fetch, settings.lifecycle,settings.commands,settings.sharedGame,settings.backups) : undefined
  const app = createApp(settings, { ...store, nodes })
  app.addHook('onClose', () => store.close())
  if (nodes) app.addHook('onClose', () => nodes.close())
  await store.checkRole()
  if (settings.auth && store.userStore) {
    await store.acquireWriter()
    await initializeAdmin(store.userStore, process.env.INITIAL_ADMIN_USERNAME, process.env.INITIAL_ADMIN_PASSWORD)
  }
  if (nodes) { await nodes.checkRole(); await nodes.acquireWriter() }
  await app.listen({ host: settings.host, port: settings.port })
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void app.close() })
}
main().catch((failure: unknown) => {
  // Configuration and driver exceptions can contain URLs/passwords. Do not dump
  // them to stderr (or let Fastify serialize upstream exceptions).
  const message = failure instanceof Error ? failure.message : ''
  const safeReasons = /^(?:Invalid (?:numeric configuration|session cookie configuration|auth\/users owner|nodes owner|lifecycle owner|catalog owner|commands owner|shared game owner|backups owner|app environment)|PostgreSQL is required|.*(?:writer|executor|owner) already running|A dedicated (?:users-only|SELECT-only|nodes-only) writer role is required|(?:Shared game|Commands|Catalog|Lifecycle|Backups) requires TypeScript nodes and auth|Nodes requires the shared TypeScript auth module)$/
  const reason = safeReasons.test(message) ? ` Reason: ${message}.` : ''
  process.stderr.write(`API startup failed; check configuration, database role and auth/users writer ownership.${reason}\n`)
  process.exit(1)
})

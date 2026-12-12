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
main().catch(() => {
  // Configuration and driver exceptions can contain URLs/passwords. Do not dump
  // them to stderr (or let Fastify serialize upstream exceptions).
  process.stderr.write('API startup failed; check configuration, database role and auth/users writer ownership.\n')
  process.exit(1)
})

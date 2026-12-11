import { config } from './config.js'
import { database } from './database.js'
import { createApp } from './app.js'

async function main() {
  const settings = config()
  const store = database(settings.databaseUrl)
  const app = createApp(settings, store)
  app.addHook('onClose', () => store.close())
  await store.checkRole()
  await app.listen({ host: settings.host, port: settings.port })
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void app.close() })
}
main().catch(() => {
  // Configuration and driver exceptions can contain URLs/passwords. Do not dump
  // them to stderr (or let Fastify serialize upstream exceptions).
  process.stderr.write('Read-only pilot startup failed; check internal configuration and SELECT-only database access.\n')
  process.exit(1)
})

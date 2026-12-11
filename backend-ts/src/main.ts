import { config } from './config.js'
import { database } from './database.js'
import { createApp } from './app.js'
import { hashPassword } from './session.js'

async function main() {
  const settings = config()
  const store = database(settings.databaseUrl, !!settings.auth)
  const app = createApp(settings, store)
  app.addHook('onClose', () => store.close())
  await store.checkRole()
  if (settings.auth && store.userStore) {
    await store.acquireWriter()
    const username = process.env.INITIAL_ADMIN_USERNAME
    const password = process.env.INITIAL_ADMIN_PASSWORD
    if (username && password && !await store.userStore.find(username)) await store.userStore.create(username, await hashPassword(password), 'admin')
  }
  await app.listen({ host: settings.host, port: settings.port })
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void app.close() })
}
main().catch(() => {
  // Configuration and driver exceptions can contain URLs/passwords. Do not dump
  // them to stderr (or let Fastify serialize upstream exceptions).
  process.stderr.write('Read-only pilot startup failed; check internal configuration and SELECT-only database access.\n')
  process.exit(1)
})

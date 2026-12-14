import { config } from './config.js'
import { database } from './database.js'
import { hashPassword } from './session.js'

async function main() {
  const settings = config()
  if (!settings.auth || process.argv[2] !== 'reset-admin-password') throw new Error('TypeScript ownership and reset-admin-password required')
  const username = process.argv[3] || 'admin'
  // Read two lines from a pipe: no password in process arguments or output.
  // The runbook uses a hidden interactive shell prompt to populate this pipe.
  let input = ''
  for await (const chunk of process.stdin) { input += chunk; if (input.length > 4096) throw new Error('Invalid input') }
  const [password, confirmation] = input.replace(/\r/g, '').split('\n')
  if (!password || [...password].length < 8 || password !== confirmation) throw new Error('Invalid password confirmation')
  const store = database(settings.databaseUrl, true)
  try {
    await store.checkRole(); await store.acquireWriter()
    const user = await store.userStore!.find(username)
    if (!user || user.role !== 'admin') throw new Error('Existing administrator required')
    await store.userStore!.update(user.id, { password_hash: await hashPassword(password) })
    process.stdout.write('Administrator password reset.\n')
  } finally { await store.close() }
}
main().catch(() => { process.stderr.write('Administrator reset failed; check ownership, target, confirmation and stopped writer.\n'); process.exitCode = 1 })

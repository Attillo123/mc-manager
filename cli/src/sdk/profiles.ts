import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { authRequired, http, identity, normalizeOrigin, sessionSchema, type Session } from './http'
import { PanelError, safeError, success } from './result'

const profileName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/)
const binding = z.strictObject({ profile: profileName, origin: z.string(), username: identity.shape.username })
type Binding = z.infer<typeof binding>
export type Connect = () => Promise<{
  binding: Binding
  delivery?: { key: string; submit: (serverId: string, command: string) => Promise<void> }
  get: <T>(path: string, schema: z.ZodType<T>) => Promise<T>
}>

// A stable key also avoids OS-specific target length and character restrictions.
function key({ profile, origin, username }: Binding) {
  return createHash('sha256').update(JSON.stringify([profile, origin, username])).digest('hex')
}
async function systemEntry(id: string) {
  const { AsyncEntry } = await import('@napi-rs/keyring')
  return new AsyncEntry('mc-manager-cli', id, { linux: { store: 'secret-service' } })
}
type Entry = Pick<Awaited<ReturnType<typeof systemEntry>>, 'getPassword' | 'setPassword' | 'deletePassword'>
const storageError = () => new PanelError('STORAGE_UNAVAILABLE', '请检查本机配置和系统凭据库是否可用、已安装且已解锁；不会改用明文会话。')
async function storage<T>(fn: () => Promise<T>) {
  try { return await fn() } catch { throw storageError() }
}

export function profiles(profile = 'default', directory = join(homedir(), '.mcman', 'profiles'),
  entry: (id: string) => Promise<Entry> = systemEntry) {
  if (!profileName.safeParse(profile).success) throw new PanelError('INVALID_INPUT', 'profile 须为 1–48 位字母、数字、下划线或短横线，以字母或数字开头。')
  const file = (name: string) => join(directory, `profile-${name}.json`)
  const read = (name: string) => storage(async () => {
    try {
      const data = binding.parse(JSON.parse(await readFile(file(name), 'utf8')))
      if (data.profile !== name || normalizeOrigin(data.origin) !== data.origin) throw storageError()
      return data
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw e
    }
  })
  const session = (data: Binding) => storage(async () => {
    const raw = await (await entry(key(data))).getPassword()
    return raw === null ? null : sessionSchema.parse(JSON.parse(raw))
  })
  const clear = (data: Binding) => storage(async () => (await entry(key(data))).deletePassword())

  async function connect(pinned?: Binding | null) {
    const current = await read(profile)
    if (!current) throw authRequired()
    if (pinned !== undefined && (!pinned || key(current) !== key(pinned))) {
      throw new PanelError('AUTH_REQUIRED', 'profile 绑定已改变，请核对面板及用户并重启 MCP。')
    }
    const value = await session(current)
    if (!value || value.expiresAt <= Date.now()) throw authRequired()
    const client = http(current.origin)
    const authenticated = async <T>(operation: () => Promise<T>) => {
      try { return await operation() } catch (error) {
        if (error instanceof PanelError && error.code === 'AUTH_REQUIRED') {
          // A different process may have logged in again while the request was in flight.
          const latest = await session(current)
          if (latest?.token === value.token && latest.expiresAt === value.expiresAt && latest.deliveryKey === value.deliveryKey) await clear(current)
        }
        throw error
      }
    }
    return {
      binding: current,
      get: <T>(path: string, schema: z.ZodType<T>) => authenticated(() => client.get(value, path, schema)),
      delivery: value.deliveryKey ? {
        key: value.deliveryKey,
        submit: (id: string, command: string) => authenticated(() => client.submitGive(value, id, command)),
      } : undefined,
    }
  }
  return {
    connect,
    async pin(): Promise<Connect> {
      // Even with a broken config, local item tools must still work.
      try {
        const pinned = await read(profile) ?? null
        return () => connect(pinned)
      } catch { return async () => { throw storageError() } }
    },
    async list() {
      const names = await storage(() => readdir(directory).catch(e => {
        if (e.code === 'ENOENT') return [] as string[]
        throw e
      }))
      const result: Binding[] = []
      for (const name of names.sort()) {
        const match = /^profile-([a-zA-Z0-9_-]+)\.json$/.exec(name)
        if (match && profileName.safeParse(match[1]).success) {
          const data = await read(match[1])
          if (data) result.push(data)
        }
      }
      return success(result)
    },
    async login(address: string, username: string, password: string, enableItemGive = false) {
      const origin = normalizeOrigin(address)
      const previous = await read(profile)
      const data = { profile, origin, username }
      const vault = await storage(() => entry(key(data)))
      const client = http(origin)
      const value = await client.login(username, password)
      const user = await client.get(value, '/auth/me', identity)
      if (user.username !== username) throw authRequired()
      // Opt-in belongs to this exact login, not to an editable profile file.
      if (enableItemGive) {
        if (user.role !== 'admin') throw new PanelError('FORBIDDEN', '仅管理员可启用物品发放。')
        value.deliveryKey = randomBytes(32).toString('base64url')
      }
      await storage(async () => {
        await mkdir(directory, { recursive: true, mode: 0o700 })
        const next = file(profile) + '.' + randomUUID()
        await writeFile(next, JSON.stringify(data), { mode: 0o600, flag: 'wx' })
        try {
          await vault.setPassword(JSON.stringify(value))
          await rename(next, file(profile))
        } catch (error) {
          await unlink(next).catch(() => {})
          throw error
        }
      })
      if (previous && key(previous) !== key(data)) await clear(previous)
      return success({ ...data, role: user.role, itemGiveEnabled: !!value.deliveryKey })
    },
    async logout() {
      const data = await read(profile)
      if (!data) throw authRequired()
      let value: Session | null
      try { value = await session(data) } finally { await clear(data) }
      const local = { profile, localCleared: true, panelLogout: false }
      if (!value || value.expiresAt <= Date.now()) return success(local)
      try {
        await http(data.origin).logout(value)
        return success({ ...local, panelLogout: true })
      } catch (error) {
        return success(local, [{ source: 'panel', code: safeError(error).code, message: '本机会话已清理，但面板注销未确认。' }])
      }
    },
  }
}

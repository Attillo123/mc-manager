import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { PanelError } from './result'

export const previewId = z.string().regex(/^[a-f0-9]{48}$/)
export const stale = () => new PanelError('PREVIEW_STALE', '预览已失效、已使用或目标已变化，请重新预览。')
const lifetime = 5 * 60_000
export type PreviewStore = {
  mode: 'cli' | 'mcp'
  put(id: string, data: Buffer): Promise<void>
  take(id: string): Promise<Buffer>
}
export function memoryPreviews(): PreviewStore {
  const records = new Map<string, Buffer>()
  return {
    mode: 'mcp',
    async put(id, data) {
      if (records.size >= 128) records.delete(records.keys().next().value!)
      records.set(id, data)
    },
    async take(id) {
      const data = records.get(id)
      if (!data) throw stale()
      records.delete(id)
      return data
    },
  }
}

export function filePreviews(root = join(homedir(), '.mcman')): PreviewStore {
  const dir = join(root, 'previews')
  async function ensure() {
    for (const path of [root, dir]) {
      await mkdir(path, { mode: 0o700 }).catch(e => { if (e.code !== 'EEXIST') throw e })
      const stat = await lstat(path)
      if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & (path === dir ? 0o077 : 0o022))))) throw stale()
    }
  }
  const exclusive = { flag: 'wx', mode: 0o600 }
  return {
    mode: 'cli',
    async put(id, data) {
      await ensure()
      for (const name of await readdir(dir)) {
        if (!/^[a-f0-9]{48}(\.used)?$/.test(name)) continue
        const file = join(dir, name)
        const stat = await lstat(file).catch(() => null)
        if (stat?.isFile() && stat.mtimeMs < Date.now() - lifetime) await unlink(file).catch(() => {})
      }
      await writeFile(join(dir, previewId.parse(id)), data, exclusive)
    },
    async take(id) {
      await ensure()
      const path = join(dir, previewId.parse(id))
      const stat = await lstat(path)
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw stale()
      // Exclusive tombstone survives a crash, concurrent readers and restoration of a copied ticket.
      await writeFile(path + '.used', '', exclusive)
      const data = await readFile(path)
      await unlink(path)
      return data
    },
  }
}

// Authenticate the entire snapshot, including expiry, with the key of this login.
export async function issue(store: PreviewStore, key: string, snapshot: unknown) {
  const id = randomBytes(24).toString('hex')
  const expiresAt = Date.now() + lifetime
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64url'), iv)
  cipher.setAAD(Buffer.from(`${store.mode}:${id}`))
  const data = Buffer.concat([iv, cipher.update(JSON.stringify({ expiresAt, snapshot })), cipher.final(), cipher.getAuthTag()])
  try { await store.put(id, data) } catch {
    throw new PanelError('STORAGE_UNAVAILABLE', '无法安全保存短期预览，请检查本机目录权限。')
  }
  return { previewId: id, expiresAt: new Date(expiresAt).toISOString() }
}
export async function claim(store: PreviewStore, key: string, id: string): Promise<{ expiresAt: number; snapshot: unknown }> {
  try {
    const data = await store.take(previewId.parse(id))
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64url'), data.subarray(0, 12))
    decipher.setAAD(Buffer.from(`${store.mode}:${id}`))
    decipher.setAuthTag(data.subarray(-16))
    const ticket = JSON.parse(Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString())
    if (!Number.isSafeInteger(ticket.expiresAt) || ticket.expiresAt <= Date.now()) throw stale()
    return ticket
  } catch { throw stale() }
}

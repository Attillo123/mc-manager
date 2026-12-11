import { readFile, realpath, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join, relative, isAbsolute } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { currentUser, HttpFailure, pathInteger, type UserStore, type AuthSettings } from './users.js'
import type { NodesStore } from './nodes-store.js'
import type { components } from '../../frontend-react/src/api/schema.js'

type Options = components['schemas']['ToolOptions']
type Entry = components['schemas']['ResourceEntry']
export const categories = ['items', 'blocks', 'effects', 'structures', 'biomes', 'pois'] as const
const versionPattern = /^(?:1\.(?:2[0-9]|[3-9][0-9])(?:\.\d+)?|(?:2[6-9]|[3-9][0-9])\.\d+(?:\.\d+)?)(?![\s\S])/
const resourcePattern = /^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+(?![\s\S])/
const iconPattern = /^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*\.png(?![\s\S])/
const root = fileURLToPath(new URL('../../backend/app/data/minecraft/', import.meta.url))
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const empty = (version: string | null, message: string): Options => ({ version, available: false, message, items: [], blocks: [], effects: [], structures: [], biomes: [], pois: [] })
const release = (value: string) => value.split('.').map(Number).concat([0, 0]).slice(0, 3)
const compare = (a: string, b: string) => { const x = release(a), y = release(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0 }
function entry(value: unknown): Entry {
  if (!object(value)) throw new Error('Invalid resource')
  const keys = ['id', 'name_zh', 'name_en', 'aliases', 'category', 'max_stack_size', 'max_level', 'icon', 'since', 'until']
  if (Object.keys(value).some(key => !keys.includes(key)) || typeof value.id !== 'string' || !resourcePattern.test(value.id) || !value.id.includes(':')) throw new Error('Invalid resource')
  const result: Record<string, unknown> = { name_zh: '', name_en: '', aliases: [], category: 'uncategorized', max_stack_size: null, max_level: 255, icon: null, since: null, until: null, ...value }
  for (const key of ['name_zh', 'name_en', 'category']) if (typeof result[key] !== 'string') throw new Error('Invalid resource')
  if (!Array.isArray(result.aliases) || result.aliases.some(value => typeof value !== 'string')) throw new Error('Invalid aliases')
  for (const [key, maximum] of [['max_stack_size', 99], ['max_level', 255]] as const) { const value = result[key]; if (value === null && key === 'max_stack_size') continue; if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > maximum) throw new Error('Invalid limits') }
  if (result.icon !== null && (typeof result.icon !== 'string' || !iconPattern.test(result.icon))) throw new Error('Invalid icon')
  for (const key of ['since', 'until']) if (result[key] !== null && (typeof result[key] !== 'string' || !versionPattern.test(result[key] as string))) throw new Error('Invalid release')
  return result as Entry
}
export function versionCatalog(dataRoot = root) {
  return {
    async load(version: string | null): Promise<Options> {
      if (!version || !versionPattern.test(version)) return empty(version, '服务器未报告可识别的 Java 版本，无法选择版本数据。')
      try {
        const folder = join(dataRoot, version)
        const manifest: unknown = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8'))
        if (!object(manifest) || manifest.version !== version || manifest.command_profile !== 'java-1.20+' || !manifest.source || Array.isArray(manifest.source) && !manifest.source.length || object(manifest.source) && !Object.keys(manifest.source).length) throw new Error('Invalid manifest')
        const result: Options = { version, available: true, message: null, items: [], blocks: [], effects: [], structures: [], biomes: [], pois: [] }
        for (const category of categories) {
          const rows: unknown = JSON.parse(await readFile(join(folder, `${category}.json`), 'utf8'))
          if (!Array.isArray(rows)) throw new Error('Invalid registry')
          const entries = rows.map(entry)
          if (new Set(entries.map(value => value.id)).size !== entries.length) throw new Error('Duplicate resource')
          result[category] = entries.filter(value => (!value.since || compare(value.since, version) <= 0) && (!value.until || compare(version, value.until) <= 0))
        }
        return result
      } catch { return empty(version, `缺少或无法读取 ${version} 版本数据，请导入对应版本注册表后刷新。`) }
    },
    async icon(version: string, icon: string): Promise<{ body: Buffer; size: number; modified: Date }> {
      const data = await this.load(version)
      if (!data.available || !categories.some(category => data[category]?.some(value => value.icon === icon))) throw new HttpFailure(404, '图标不存在')
      let path: string
      try {
        const base = await realpath(join(dataRoot, version, 'icons'))
        path = await realpath(join(base, icon))
        const inside = relative(base, path)
        if (inside.startsWith('..') || isAbsolute(inside) || !(await stat(path)).isFile()) throw new Error('Invalid file')
      } catch { throw new HttpFailure(404, '图标不存在') }
      const body = await readFile(path)
      if (!body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new HttpFailure(404, '图标格式无效')
      const info = await stat(path)
      return { body, size: info.size, modified: info.mtime }
    },
  }
}
export function registerCatalog(app: FastifyInstance, nodes: NodesStore, users: UserStore, auth: AuthSettings, catalog = versionCatalog()) {
  const viewer = async (request: import('fastify').FastifyRequest) => { await currentUser(request, users, auth.secret) }
  app.get('/api/v1/servers/:server_id/tools/options', { preHandler: viewer }, async request => catalog.load((await nodes.remoteDetail(pathInteger(request, 'server_id'))).reported_version))
  app.get('/api/v1/catalog/:version/icons/*', { preHandler: viewer }, async (request, reply) => {
    const { version, '*': icon } = request.params as { version: string; '*': string }
    const file = await catalog.icon(version, icon)
    return reply.header('Content-Type', 'image/png').header('Cache-Control', 'public, max-age=604800').header('Content-Length', file.size).header('Last-Modified', file.modified.toUTCString()).send(file.body)
  })
}

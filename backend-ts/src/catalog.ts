import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import { versionRoot } from './version-root.js'
import { join, relative, isAbsolute } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { currentUser, HttpFailure, pathInteger, type UserStore, type AuthSettings } from './users.js'
import type { NodesStore } from './nodes-store.js'
import type { components } from '../../frontend-react/src/api/schema.js'

type Options = components['schemas']['ToolOptions']
type Entry = components['schemas']['ResourceEntry']
export const categories = ['items', 'blocks', 'effects', 'structures', 'biomes', 'pois'] as const
export const versionPattern = /^(?:1\.(?:2[0-9]|[3-9][0-9])(?:\.\d+)?|(?:2[6-9]|[3-9][0-9])\.\d+(?:\.\d+)?)(?![\s\S])/
const resourcePattern = /^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+(?![\s\S])/
const iconPattern = /^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*\.png(?![\s\S])/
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
// Mark only legacy, auto-generated catalogs. Keep migration state out of the API schema.
export const needsIconSupplement = new WeakSet<object>()
async function addSupplement(folder: string, category: 'items' | 'blocks', rows: Entry[]) {
  const prefix = `model-v1/${category}/minecraft`
  const files = new Set(await readdir(join(folder, 'icons', prefix)).catch(() => []))
  for (const row of rows) {
    if (row.icon || !/^minecraft:[a-z0-9_-]+$/.test(row.id)) continue
    const file = `${row.id.slice(10)}.png`
    if (files.has(file)) row.icon = `${prefix}/${file}`
  }
}

export function versionCatalog(dataRoot?: string) {
  const cache = new Map<string, { expires: number; pending: Promise<Options> }>()
  const approved = new WeakMap<Options, Set<string>>()
  async function read(version: string): Promise<Options> {
    try {
      const folder = join(dataRoot ?? versionRoot(version), version)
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
      const legacy = manifest.source === `Mojang Vanilla ${version}` && !manifest.icon_revision
      const supplement = legacy && await stat(join(folder, 'icons/model-v1')).then(info => info.isDirectory(), () => false)
      if (legacy && !supplement) needsIconSupplement.add(result)
      if (supplement) {
        await addSupplement(folder, 'items', result.items ?? [])
        await addSupplement(folder, 'blocks', result.blocks ?? [])
      }
      approved.set(result, new Set(categories.flatMap(key => result[key]?.map(row => row.icon || '') ?? []).filter(Boolean)))
      return result
    } catch { return empty(version, `缺少或无法读取 ${version} 版本数据，请导入对应版本注册表后刷新。`) }
  }
  return {
    invalidate(version: string) { cache.delete(version) },
    async load(version: string | null): Promise<Options> {
      if (!version || !versionPattern.test(version)) return empty(version, '服务器未报告可识别的 Java 版本，无法选择版本数据。')
      const existing = cache.get(version)
      if (existing && existing.expires > Date.now()) return existing.pending
      const pending = read(version)
      cache.set(version, { expires: Date.now() + 60_000, pending })
      if (cache.size > 8) cache.delete(cache.keys().next().value!)
      const data = await pending
      if (!data.available && cache.get(version)?.pending === pending) cache.delete(version)
      return data
    },
    async icon(version: string, icon: string): Promise<{ body: Buffer; size: number; modified: Date; etag: string }> {
      const data = await this.load(version)
      if (!data.available || !approved.get(data)?.has(icon)) throw new HttpFailure(404, '图标不存在')
      let path: string
      try {
        const base = await realpath(join(dataRoot ?? versionRoot(version), version, 'icons'))
        path = await realpath(join(base, icon))
        const inside = relative(base, path)
        if (inside.startsWith('..') || isAbsolute(inside) || !(await stat(path)).isFile()) throw new Error('Invalid file')
      } catch { throw new HttpFailure(404, '图标不存在') }
      const body = await readFile(path)
      if (!body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new HttpFailure(404, '图标格式无效')
      const info = await stat(path)
      const seconds = info.mtimeMs / 1000
      const stamp = Number.isInteger(seconds) ? String(seconds) + '.0' : String(seconds)
      return { body, size: info.size, modified: info.mtime, etag: '"' + createHash('md5').update(stamp + '-' + info.size).digest('hex') + '"' }
    },
  }
}
export const sharedCatalog = versionCatalog()
export function registerCatalog(app: FastifyInstance, nodes: NodesStore | undefined, users: UserStore, auth: AuthSettings, catalog = sharedCatalog) {
  const viewer = async (request: import('fastify').FastifyRequest) => { await currentUser(request, users, auth.secret) }
  if (nodes) app.get('/api/v1/servers/:server_id/tools/options', { preHandler: viewer }, async request => catalog.load((await nodes.remoteDetail(pathInteger(request, 'server_id'))).reported_version))
  app.get('/api/v1/catalog/:version/icons/*', { preHandler: viewer }, async (request, reply) => {
    const { version, '*': icon } = request.params as { version: string; '*': string }
    const file = await catalog.icon(version, icon)
    reply.header('Content-Type', 'image/png').header('Cache-Control', 'public, max-age=604800').header('Content-Length', file.size).header('Last-Modified', file.modified.toUTCString()).header('ETag', file.etag).header('Accept-Ranges', 'bytes')
    if (request.headers['if-none-match'] === file.etag) return reply.code(304).removeHeader('Content-Length').send()
    const range = request.headers.range
    const useRange = !request.headers['if-range'] || request.headers['if-range'] === file.etag || request.headers['if-range'] === file.modified.toUTCString()
    if (range && useRange) {
      const plain = (status: number, message: string) => reply.code(status).header('Content-Type', 'text/plain; charset=utf-8').header('Content-Length', Buffer.byteLength(message)).send(message)
      const split = range.indexOf('=')
      if (split < 0) return plain(400, 'Malformed range header.')
      if (range.slice(0, split).trim().toLowerCase() !== 'bytes') return plain(400, 'Only support bytes range')
      const ranges: [number, number][] = []
      for (const part of range.slice(split + 1).split(',')) {
        const pair = part.trim().split('-')
        if (pair.length !== 2 || !pair[0].trim() && !pair[1].trim()) continue
        const startText = pair[0].trim(), endText = pair[1].trim()
        const numeric = (value: string) => /^[+]?[0-9]+$/.test(value)
        if (startText && !numeric(startText) || endText && !numeric(endText)) continue
        const start = startText ? Number(startText) : file.size - Number(endText)
        const end = startText && endText && Number(endText) < file.size ? Number(endText) + 1 : file.size
        ranges.push([start, end])
      }
      if (!ranges.length) return plain(400, 'Range header: range must be requested')
      if (ranges.some(([start]) => start < 0 || start >= file.size)) { reply.header('Content-Range', 'bytes */' + file.size); return plain(416, '') }
      if (ranges.some(([start,end]) => start > end)) return plain(400, 'Range header: start must be less than end')
      ranges.sort((a,b)=>a[0]-b[0]); const merged: [number,number][]=[]
      for (const [start,end] of ranges) { const last=merged.at(-1); if(last && start<=last[1]) last[1]=Math.max(last[1],end); else merged.push([start,end]) }
      if (merged.length === 1) { const [start,end]=merged[0]; return reply.code(206).header('Content-Range','bytes '+start+'-'+(end-1)+'/'+file.size).header('Content-Length',end-start).send(file.body.subarray(start,end)) }
      const boundary=randomBytes(13).toString('hex'), chunks: Buffer[]=[]
      for(const [start,end] of merged) chunks.push(Buffer.from('--'+boundary+'\r\nContent-Type: image/png\r\nContent-Range: bytes '+start+'-'+(end-1)+'/'+file.size+'\r\n\r\n'),file.body.subarray(start,end),Buffer.from('\r\n'))
      chunks.push(Buffer.from('--'+boundary+'--')); const body=Buffer.concat(chunks)
      return reply.code(206).header('Content-Type','multipart/byteranges; boundary='+boundary).header('Content-Length',body.length).send(body)
    }
    return reply.send(file.body)
  })
}

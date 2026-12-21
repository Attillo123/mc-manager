import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { needsIconSupplement, sharedCatalog, versionPattern } from './catalog.js'
import { versionRoot } from './version-root.js'

const generator = fileURLToPath(new URL('../../tools/version-data/generate.py', import.meta.url))
const execute = promisify(execFile)
const active = new Set<string>()
const failed = new Map<string, number>()
let queue = Promise.resolve()

// Only run for trusted instance/job versions. Serialize JVMs and keep backend secrets out of the child.
export function prepareVersion(version: string | null, supplement = false) {
  const root = process.env.MC_VERSION_DATA
  if (!root || !version || !versionPattern.test(version) || versionRoot(version) !== root) return
  const folder = join(root, version)
  if (!supplement && existsSync(folder) && (!existsSync(join(folder, 'manifest.json')) || version.startsWith('1.') || existsSync(join(folder, 'gamerules.json')))) return
  if ((failed.get(version) ?? 0) > Date.now()) return 'failed'
  if (!active.has(version)) {
    active.add(version)
    queue = queue.then(async () => {
      try {
        const { PATH, SystemRoot, TEMP, HOME, JAVA_HOME } = process.env
        const { stderr } = await execute(process.platform === 'win32' ? 'python' : 'python3', ['-X', 'utf8', generator, version, root], {
          timeout: 600_000, maxBuffer: 2 << 20, windowsHide: true,
          env: { PATH, SystemRoot, TEMP, HOME, JAVA_HOME, PYTHONDONTWRITEBYTECODE: '1' },
        })
        if (stderr.includes('Ignoring invalid client export:')) console.warn('Invalid client icon export; using vanilla textures for', version)
        sharedCatalog.invalidate(version)
        failed.delete(version)
      } catch (error) {
        failed.set(version, Date.now() + 60_000)
        console.warn('Version data generation failed', version, (error as Error).message.slice(-600))
      } finally { active.delete(version) }
    })
  }
  return 'pending'
}

export function withPreparation<T extends { version: string | null; available: boolean }>(data: T) {
  if (data.available) {
    if (!needsIconSupplement.has(data)) return data
    const preparation = prepareVersion(data.version, true)
    return preparation ? { ...data, preparation } : data
  }
  const preparation = prepareVersion(data.version)
  if (!preparation) return data
  return { ...data, preparation, message: preparation === 'pending'
    ? `正在准备 ${data.version} 的官方版本数据，完成后会自动刷新。`
    : '生成版本数据失败，请检查后端日志和网络，一分钟后可重新加载。' }
}

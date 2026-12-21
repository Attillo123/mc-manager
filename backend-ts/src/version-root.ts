import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const bundled = fileURLToPath(new URL('../../backend/app/data/minecraft/', import.meta.url))
// Never mask bundled client-rendered icons with generated data.
export function versionRoot(version: string) {
  return process.env.MC_VERSION_DATA && !existsSync(join(bundled, version)) ? process.env.MC_VERSION_DATA : bundled
}

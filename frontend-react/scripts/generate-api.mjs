import { spawnSync } from 'node:child_process'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import openapiTS, { astToString } from 'openapi-typescript'

const temporary = await mkdtemp(join(tmpdir(), 'mc-manager-openapi-'))
try {
  const exported = join(temporary, 'openapi.json')
  const result = spawnSync(process.env.PYTHON || 'python', ['scripts/export_openapi.py', exported], { stdio: 'inherit' })
  if (result.status !== 0) throw new Error('FastAPI export failed; install backend dependencies and set PYTHON if needed.')
  const snapshot = await readFile(exported, 'utf8')
  const types = astToString(await openapiTS(JSON.parse(snapshot)))
  for (const [path, content] of [['openapi.json', snapshot], ['src/api/schema.d.ts', types]]) {
    if (process.argv.includes('--check')) {
      if ((await readFile(path, 'utf8')).replace(/\r\n/g, '\n') !== content) throw new Error(`${path} differs; run npm run api:generate`)
    } else await writeFile(path, content)
  }
} finally { await rm(temporary, { recursive: true, force: true }) }

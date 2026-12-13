import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = new URL('.', import.meta.url)
const rootPath = fileURLToPath(root)
const fixture = fileURLToPath(new URL('./FixtureServer.java', root))
const goDir = fileURLToPath(new URL('./go-supervisor', root))
const output = process.argv[2] || 'runtime-comparison.json'
const classes = mkdtempSync(join(tmpdir(), 'mc-runtime-classes-'))
const java = process.env.JAVA || (process.platform === 'win32' ? 'java.exe' : 'java')

await run('javac', ['-d', classes, fixture], rootPath, false)

function run(command, args, cwd, parseJson = true) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] })
    let text = ''
    child.stdout.on('data', chunk => { text += chunk })
    child.once('error', reject)
    child.once('close', code => {
      if (code !== 0) reject(new Error(`${command} exited with ${code}: ${text}`))
      else if (!parseJson) resolve(text)
      else {
        const lastLine = text.trim().split(/\r?\n/).at(-1)
        if (!lastLine) reject(new Error(`${command} produced no JSON output`))
        else resolve(JSON.parse(lastLine))
      }
    })
  })
}

const node = await run(process.execPath, ['node-supervisor.mjs', '--fixture', fixture, '--java', java, '--classes', classes], rootPath)
const go = await run('go', ['run', '.', '--java', java, '--classes', classes], goDir)
const report = { protocol: 1, node, go, same_fixture: true, platform: process.platform }
writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`)
console.log(JSON.stringify(report))
rmSync(classes, { recursive: true, force: true })

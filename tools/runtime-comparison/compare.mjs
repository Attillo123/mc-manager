import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = new URL('.', import.meta.url)
const rootPath = fileURLToPath(root)
const fixture = fileURLToPath(new URL('./FixtureServer.java', root))
const goDir = fileURLToPath(new URL('./go-supervisor', root))
const output = process.argv[2] || 'runtime-comparison.json'
const classes = mkdtempSync(join(tmpdir(), 'mc-runtime-classes-'))
const scratch = mkdtempSync(join(tmpdir(), 'mc-runtime-comparison-'))
const goBinary = join(scratch, process.platform === 'win32' ? 'go-supervisor.exe' : 'go-supervisor')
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

function waitForFile(path) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 10000
    const timer = setInterval(() => {
      if (existsSync(path)) { clearInterval(timer); resolve(JSON.parse(readFileSync(path, 'utf8'))); return }
      if (Date.now() > deadline) { clearInterval(timer); reject(new Error(`timed out waiting for ${path}`)) }
    }, 10)
  })
}

async function crashRecovery(command, args) {
  const crashFile = join(scratch, `crash-${Math.random().toString(16).slice(2)}.json`)
  const child = spawn(command, [...args, '--crash-file', crashFile], { cwd: rootPath, stdio: ['ignore', 'ignore', 'inherit'] })
  const metadata = await waitForFile(crashFile)
  child.kill('SIGKILL')
  await new Promise(resolve => child.once('close', resolve))
  try { process.kill(metadata.pid, 'SIGTERM') } catch (error) { if (error.code !== 'ESRCH') throw error }
  await new Promise(resolve => setTimeout(resolve, 300))
  if (process.platform === 'linux' && !existsSync(metadata.marker)) {
    try { process.kill(-metadata.pid, 'SIGTERM') } catch (error) { if (error.code !== 'ESRCH') throw error }
    await new Promise(resolve => setTimeout(resolve, 300))
  }
  return { platform: metadata.platform, recovered: existsSync(metadata.marker), pid: metadata.pid, process_group: process.platform === 'linux' }
}

await run('go', ['build', '-o', goBinary, '.'], goDir, false)
const nodeArgs = ['node-supervisor.mjs', '--fixture', fixture, '--java', java, '--classes', classes, '--duration-ms', '2000']
const goArgs = ['--java', java, '--classes', classes, '--duration-ms', '2000']
const node = await run(process.execPath, nodeArgs, rootPath)
const go = await run(goBinary, goArgs, goDir)
const nodeCrash = await crashRecovery(process.execPath, ['node-supervisor.mjs', '--fixture', fixture, '--java', java, '--classes', classes])
const goCrash = await crashRecovery(goBinary, ['--java', java, '--classes', classes])
const report = { protocol: 2, node, go, node_crash: nodeCrash, go_crash: goCrash, same_fixture: true, platform: process.platform }
writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`)
console.log(JSON.stringify(report))
rmSync(classes, { recursive: true, force: true })
rmSync(scratch, { recursive: true, force: true })

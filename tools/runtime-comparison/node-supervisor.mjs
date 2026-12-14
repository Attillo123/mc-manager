import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'

const fixture = process.argv[process.argv.indexOf('--fixture') + 1]
const java = process.argv[process.argv.indexOf('--java') + 1]
const classes = process.argv[process.argv.indexOf('--classes') + 1]
const crashIndex = process.argv.indexOf('--crash-file')
const durationIndex = process.argv.indexOf('--duration-ms')
const crashFile = crashIndex >= 0 ? process.argv[crashIndex + 1] : undefined
const durationValue = durationIndex >= 0 ? process.argv[durationIndex + 1] : undefined
const durationMs = Number.isInteger(Number(durationValue)) ? Number(durationValue) : 500
if (!fixture || !java || !classes) throw new Error('--fixture, --java and --classes are required')

const folder = mkdtempSync(join(tmpdir(), 'mc-runtime-node-'))
const marker = join(folder, 'helper-stopped')
const maxLogLines = 1000
const logs = new Array(maxLogLines)
let nextLog = 0
let totalLines = 0
const started = performance.now()
const child = spawn(java, ['-cp', classes, 'FixtureServer', marker], {
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: process.platform === 'linux',
})
let readyAt
let helperPid
const read = chunk => {
  for (const line of chunk.toString().split(/\r?\n/)) {
    if (!line) continue
    if (line === 'READY') readyAt ??= performance.now()
    if (line.startsWith('HELPER_PID=')) helperPid = Number(line.slice(11))
    totalLines += 1
    logs[nextLog] = line
    nextLog = (nextLog + 1) % maxLogLines
  }
}
child.stdout.on('data', read)
child.stderr.on('data', read)
await new Promise((resolve, reject) => {
  child.once('error', reject)
  const timer = setInterval(() => {
    if (readyAt) { clearInterval(timer); resolve() }
  }, 5)
})
if (crashFile) {
  writeFileSync(crashFile, JSON.stringify({ pid: child.pid, marker, platform: process.platform }))
  await new Promise(() => {})
}
await new Promise(resolve => setTimeout(resolve, durationMs))
const stopStarted = performance.now()
if (process.platform === 'linux') process.kill(-child.pid, 'SIGTERM')
else child.kill('SIGTERM')
const exit = await new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })))
if (process.platform !== 'linux' && Number.isInteger(helperPid)) {
  try { process.kill(helperPid, 'SIGTERM') } catch { }
}
await new Promise(resolve => setTimeout(resolve, 100))
const result = {
  implementation: 'node',
  ready_ms: Math.round(readyAt - started),
  stop_ms: Math.round(performance.now() - stopStarted),
  log_lines: logs.length,
  total_log_lines: totalLines,
  dropped_log_lines: Math.max(0, totalLines - logs.length),
  helper_stopped: existsSync(marker),
  helper_pid_seen: Number.isInteger(helperPid),
  exit,
  platform: process.platform,
}
console.log(JSON.stringify(result))
rmSync(folder, { recursive: true, force: true })

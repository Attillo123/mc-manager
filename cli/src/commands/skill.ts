import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Command } from 'commander'
import { files, version } from '../../package.json'
import { failure, success } from '../sdk/result'
import { output } from './output'

const prefix = 'skills/mc-manager/'
const resources = files.filter(path => path.startsWith(prefix)).map(path => path.slice(prefix.length))
const marker = '.mcman-version'

async function stat(path: string) {
  try { return await lstat(path) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

async function skill(install: boolean) {
  const agents = join(homedir(), '.agents')
  const skills = join(agents, 'skills')
  const path = join(skills, 'mc-manager')
  const info = { target: 'codex', path, packageVersion: version }
  const expected = new Map<string, Buffer>()
  for (const file of resources) {
    expected.set(file, await readFile(join(import.meta.dirname, '..', prefix, file)))
  }
  expected.set(marker, Buffer.from(version + '\n'))

  // Do not traverse symlinks/junctions or touch an existing skill, even on upgrade.
  for (const dir of [agents, skills, path]) {
    const entry = await stat(dir)
    if (entry && !entry.isDirectory()) return failure(`路径不是普通目录：${dir}，请检查文件或链接。`)
    if (entry) continue
    if (!install) return success({ ...info, status: 'missing', installedVersion: null, differences: [...expected.keys()] })
    await mkdir(dir)
    if (dir === path) {
      await mkdir(join(path, 'references'))
      // Write the entry point last; a partial copy is not discoverable as a skill.
      const write = (file: string) => writeFile(join(path, file), expected.get(file)!, { flag: 'wx' })
      for (const file of expected.keys()) if (file !== 'SKILL.md') await write(file)
      await write('SKILL.md')
      return success({ ...info, status: 'installed', installedVersion: version, differences: [] })
    }
  }

  const differences: string[] = []
  let installedVersion: string | null = null
  // Inspect only the two known directories. Never read unexpected files or follow links.
  for (const dir of ['', 'references/']) {
    const folder = join(path, dir)
    if (!(await stat(folder))?.isDirectory()) {
      differences.push(dir)
      continue
    }
    const names = new Set(await readdir(folder))
    if (!dir) names.delete('references')
    for (const [file, bytes] of expected) {
      if (file.slice(0, file.lastIndexOf('/') + 1) !== dir) continue
      const found = names.delete(file.slice(dir.length))
      const target = join(path, file)
      const entry = found && await stat(target)
      if (!entry || !entry.isFile() || entry.size > Math.max(bytes.length, 128)) {
        differences.push(file)
        continue
      }
      const content = await readFile(target)
      if (file === marker && /^\d+\.\d+\.\d+[\w.+-]*$/.test(content.toString().trim())) installedVersion = content.toString().trim()
      if (!content.equals(bytes)) differences.push(file)
    }
    for (const name of names) differences.push(dir + name)
  }
  if (install && differences.length) return failure('目标 Skill 与包不一致，未覆盖。请运行 mcman skill status 核对并手动备份移走原目录。')
  return success({ ...info, status: differences.length ? 'different' : 'current', installedVersion, differences })
}

export function registerSkill(program: Command) {
  const group = program.command('skill').description('管理用户级 MC Manager Skill，不更改 MCP 配置')
  for (const action of ['install', 'status']) {
    const install = action === 'install'
    const command = group.command(action).description(install ? '安装产品 Skill' : '检查路径、版本与差异')
    if (install) command.requiredOption('--target <host>', '目标宿主：codex')
    else command.option('--target <host>', '目标宿主：codex', 'codex')
    command.action(async ({ target }) => {
      const result = target !== 'codex' ? failure('仅支持 --target codex。') : await skill(install).catch(() =>
        failure('无法读取包内 Skill 或访问安装目录，请检查安装包、目录权限及 skill status。', 'STORAGE_UNAVAILABLE'))
      output(result, program.opts().json)
    })
  }
}

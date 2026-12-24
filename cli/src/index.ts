#!/usr/bin/env node
import { Command, CommanderError } from 'commander'
import input from '@inquirer/input'
import password from '@inquirer/password'
import { version } from '../package.json'
import { registerItems, decimal } from './commands/item'
import { registerSkill } from './commands/skill'
import { output } from './commands/output'
import { serve } from './mcp/server'
import { filePreviews } from './sdk/previews'
import { tools } from './sdk'
import { normalizeOrigin } from './sdk/http'
import { profiles } from './sdk/profiles'
import { execute, failure, type Result } from './sdk/result'

const program = new Command().name('mcman').version(version)
  .description('MC Manager · 面板查询、物品预览与受控发放')
  .option('--profile <name>', '面板配置名称，默认仅使用 default', 'default')
  .option('--json', '以 JSON 输出结果')
  .exitOverride().configureOutput({ writeErr: () => {} })
const account = () => profiles(program.opts().profile)
const sdk = tools(() => account().connect(), {
  store: filePreviews(),
  async confirm(message, signal) {
    process.stderr.write(`${message}\n`)
    const answer = await input({ message: '确认发放请输入 GIVE，其他输入取消：' }, { output: process.stderr, signal })
    return answer === 'GIVE'
  },
})
async function print(result: Promise<Result>) { output(await result, program.opts().json) }

program.command('login').description('交互登录，保存到系统凭据库')
  .requiredOption('--url <origin>', '面板 HTTPS 根地址')
  .option('--enable-item-give', '仅管理员：为本次登录启用需人工确认的物品发放')
  .action(({ url, enableItemGive }) => print(execute(async () => {
    const origin = normalizeOrigin(url)
    const local = account()
    if (!process.stdin.isTTY || !process.stderr.isTTY) return failure('登录需要交互式终端，不能通过参数或管道输入密码。')
    const context = { output: process.stderr }
    const name = await input({ message: `${origin} 用户名`, required: true }, context)
    const secret = await password({ message: '密码', mask: true }, context)
    return local.login(origin, name, secret, enableItemGive)
  })))
program.command('logout').description('清除本机会话并请求面板注销').action(() => print(execute(() => account().logout())))
program.command('profile').command('list').description('列出已配置面板').action(() => print(execute(() => account().list())))
program.command('whoami').description('查看公开身份').action(() => print(sdk.mcman_auth_status.run({})))
program.command('health').description('面板和数据库健康').action(() => print(sdk.mcman_health.run({})))
program.command('capabilities [id]').description('查询可用能力').action(serverId => print(sdk.mcman_capabilities.run({ serverId })))
const server = program.command('server').description('查询实例')
const page = (command: Command) => command.option('--limit <n>', '每页 1–50 项，默认 50', decimal).option('--offset <n>', '偏移，默认 0', decimal)
page(server.command('list')).description('列出两类实例').action(args => print(sdk.mcman_server_list.run(args)))
server.command('status <id>').description('查询实例状态').action(serverId => print(sdk.mcman_server_status.run({ serverId })))
page(program.command('player').command('list <id>')).description('查询玩家').action((serverId, args) => print(sdk.mcman_player_list.run({ serverId, ...args })))
registerItems(program, sdk)
registerSkill(program)
program.command('mcp').description('启动 MCP stdio 服务（默认只读）').action(async () => serve(version, await account().pin()))

try {
  await program.parseAsync()
} catch (error) {
  if (error instanceof CommanderError) {
    if (error.exitCode !== 0) output(failure('命令或参数无效，使用 --help 查看用法。'), process.argv.includes('--json'))
  } else {
    console.error('mcman 启动或运行失败，请检查参数和 profile。')
    process.exitCode = 1
  }
}

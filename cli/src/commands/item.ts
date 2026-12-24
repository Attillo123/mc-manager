import { createReadStream } from 'node:fs'
import type { Command } from 'commander'
import { failure, type Result } from '../sdk/result'
import type { Tools } from '../sdk'
import { output } from './output'

export async function readDraft(file: string): Promise<Result> {
  if (file === '-' && process.stdin.isTTY) return failure('请通过管道输入 JSON，或指定草稿文件。')
  const stream = file === '-' ? process.stdin : createReadStream(file)
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const chunk of stream) {
      size += chunk.length
      if (size > 1024 * 1024) return failure('草稿文件不能超过 1 MiB。')
      chunks.push(chunk)
    }
  } catch {
    return failure('无法读取草稿，请检查文件路径和权限。')
  }
  let draft: unknown
  try {
    draft = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch {
    return failure('请提供有效的 UTF-8 JSON 草稿。')
  }
  return { ok: true, data: draft }
}

export function decimal(value: string) {
  return /^\d+$/.test(value) ? Number(value) : NaN
}

export function registerItems(program: Command, sdk: Tools) {
  const item = program.command('item').description('物品图鉴与命令生成')
  item.command('search <query>').description('按注册表 ID 或名称搜索')
    .option('--limit <n>', '每页 1–50 项，默认 10', decimal)
    .option('--offset <n>', '跳过的匹配项数，默认 0', decimal)
    .option('--server <id>', '指定 native:原生ID 或 mcsm:面板数字ID，不指定则离线')
    .action(async (query, { limit, offset, server }) => {
      output(await sdk.mcman_item_search.run({ query, limit, offset, serverId: server }), program.opts().json)
    })
  item.command('preview').description('生成 give 命令，不发放')
    .requiredOption('--file <path>', 'UTF-8 JSON 草稿，- 表示标准输入')
    .option('--server <id>', '指定 native:原生ID 或 mcsm:面板数字ID，不指定则离线')
    .action(async ({ file, server }) => {
      const draft = await readDraft(file)
      output(draft.ok ? await sdk.mcman_item_preview.run({ draft: draft.data, serverId: server }) : draft, program.opts().json)
    })
  item.command('give').description('人工确认并提交一次原生实例预览')
    .requiredOption('--preview <previewId>', '同一登录下的 CLI 预览标识')
    .action(async ({ preview }) => {
      const result = process.stdin.isTTY && process.stderr.isTTY
        ? await sdk.mcman_item_give.run({ previewId: preview })
        : failure('发放需要本人在交互终端确认，不接受管道输入。', 'CONFIRMATION_REQUIRED')
      output(result, program.opts().json)
    })
}

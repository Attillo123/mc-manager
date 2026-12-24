import { exits, type Result } from '../sdk/result'
import type { Tools } from '../sdk'

type ItemResult = Awaited<ReturnType<Tools['mcman_item_search' | 'mcman_item_preview']['run']>>
type ItemData = Extract<ItemResult, { ok: true }>['data']

function showItem(data: ItemData) {
  console.log(`${data.serverId ?? '内置图鉴'} · Java ${data.version ?? '未知'}`)
  if ('items' in data) {
    for (const item of data.items) console.log(`${item.id}\t${item.name}\t${item.name_en ?? ''}`)
    console.log(`共 ${data.total} 项，偏移 ${data.offset}，返回 ${data.items.length} 项。`)
  } else {
    console.log(data.command)
    console.log(`${data.bytes} / ${data.limitBytes} 字节`)
    if (data.previewId) console.log(`未发送 · 预览 ${data.previewId} · 到期 ${data.expiresAt}`)
    for (const message of new Set([...data.warnings, ...data.blockReasons])) console.log(message)
  }
}

export function output(result: Result, json: boolean) {
  if (!result.ok) process.exitCode = exits[result.error.code]
  if (json) return console.log(JSON.stringify(result))
  if (!result.ok) return console.error(`${result.error.code}: ${result.error.message}`)
  for (const w of result.warnings ?? []) console.error(`部分结果 · ${w.source} · ${w.code}: ${w.message}`)
  const data = result.data
  if (Array.isArray(data)) {
    if (data.length) console.table(data)
    else console.log('当前页无数据。')
    if ('total' in result) console.log(`共 ${result.total} 项。`)
  } else if (data && typeof data === 'object' && 'catalogSource' in data) {
    showItem(data as ItemData)
  } else {
    console.dir(data, { depth: 3, colors: false })
  }
}

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { tools } from '../sdk'
import type { Connect } from '../sdk/profiles'
import { memoryPreviews } from '../sdk/previews'

export async function serve(version: string, connect: Connect) {
  const server = new Server({ name: 'mc-manager', version }, { capabilities: { tools: {} } })
  const store = memoryPreviews()
  const supportsForm = () => !!server.getClientCapabilities()?.elicitation?.form
  const enabled = async () => supportsForm() && await connect().then(client => !!client.delivery, () => false)
  function entries(signal?: AbortSignal) {
    const sdk = tools(connect, supportsForm() ? {
      store, signal,
      async confirm(message, signal) {
        const answer = await server.elicitInput({
          mode: 'form', message: `请本人核对以下物品发放信息：\n${message}`,
          requestedSchema: {
            type: 'object', required: ['approve'],
            properties: { approve: { type: 'boolean', title: '我已核对并确认发送此命令' } },
          },
        }, { signal, timeout: 60_000 })
        return answer.action === 'accept' && answer.content?.approve === true
      },
    } : undefined)
    return Object.entries(sdk).map(([name, entry]) => ({ name, ...entry, write: name === 'mcman_item_give' }))
  }
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const allowWrite = await enabled()
    return { tools: entries().filter(entry => !entry.write || allowWrite).map(({ name, description, schema, write }) => ({
      name, description, annotations: { readOnlyHint: !write, openWorldHint: true, ...(write && { idempotentHint: false, destructiveHint: true }) },
      inputSchema: { ...z.toJSONSchema(schema, { io: 'input' }), type: 'object' as const },
    })) }
  })
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
    const tool = entries(extra.signal).find(entry => entry.name === params.name)
    if (!tool || (tool.write && !await enabled())) throw new McpError(ErrorCode.InvalidParams, '未知工具。')
    const result = await tool.run(params.arguments ?? {})
    return {
      isError: !result.ok, structuredContent: result,
      content: [{ type: 'text', text: JSON.stringify(result) }],
    }
  })
  await server.connect(new StdioServerTransport())
}

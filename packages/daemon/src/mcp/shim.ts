import { createRequire } from 'node:module'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { TOOL_DEFS } from './tool-defs.js'
import { validateDispatchInput } from '../execution/dispatch-contract.js'
import { ensureDaemonRunning } from '../runtime/daemon.js'
import { UdsClient } from '../transport/uds-client.js'
import { sockPath } from '../runtime/state-paths.js'

const _require = createRequire(import.meta.url)
const pkg = _require('../../package.json') as { version: string }

export async function startMcpShim(): Promise<void> {
  await ensureDaemonRunning({ expectedVersion: pkg.version })
  const client = new UdsClient(sockPath())
  const server = new Server({ name: 'cnk', version: pkg.version }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOL_DEFS as unknown as never[] }))
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const name = req.params.name
    const input = (req.params.arguments ?? {}) as Record<string, unknown>
    try {
      const args = name === 'dispatch' ? validateDispatchInput(input) : input
      const result = await client.call(name, args)
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: false }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return { content: [{ type: 'text' as const, text: JSON.stringify({ error: msg }) }], isError: true }
    }
  })
  const transport = new StdioServerTransport()
  await server.connect(transport)
  await new Promise<void>((resolve) => {
    const shutdown = (): void => { void client.close().finally(() => resolve()) }
    process.on('SIGTERM', shutdown)
    process.on('SIGINT', shutdown)
  })
}

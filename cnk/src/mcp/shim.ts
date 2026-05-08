import { createRequire } from 'node:module'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { TOOL_DEFS } from './tool-defs.js'
import { ensureDaemonRunning } from '../client/spawn.js'
import { UdsClient } from '../client/uds-client.js'
import { sockPath } from '../client/paths.js'

const _require = createRequire(import.meta.url)
const pkg = _require('../../package.json') as { version: string }

export async function startMcpShim(): Promise<void> {
  await ensureDaemonRunning({ spawnFn: defaultSpawn, expectedVersion: pkg.version })
  const client = new UdsClient(sockPath())
  const server = new Server({ name: 'cnk', version: pkg.version }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOL_DEFS as unknown as never[] }))
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const result = await client.call(req.params.name, req.params.arguments ?? {})
    return { content: [{ type: 'text', text: JSON.stringify(result) }] }
  })
  const transport = new StdioServerTransport()
  await server.connect(transport)
}

async function defaultSpawn(): Promise<void> {
  const { spawn } = await import('node:child_process')
  spawn(process.execPath, [new URL('../cli.js', import.meta.url).pathname, 'daemon', 'start', '--detach'], { detached: true, stdio: 'ignore' }).unref()
  await new Promise((r) => setTimeout(r, 250))
}

/**
 * Standalone stdio MCP server for claude-code sub-agents.
 *
 * Spawned by ClaudeAgent as a child process. Reads context from env vars:
 *   CHANAKYA_RUN_ID       - runId for this task
 *   CHANAKYA_TASK_ID      - taskId for this task
 *   CHANAKYA_SANDBOX_ROOT - absolute path to the sandbox worktree
 *   CHANAKYA_EVENTS_DIR   - absolute path to events directory (avoids cwd drift)
 *   CHANAKYA_DB_PATH      - absolute path to SQLite DB (avoids cwd drift)
 *
 * Exposes the inner agent toolset (task_complete, read_file, write_file, etc.)
 * via stdio MCP transport so Claude CLI can call them.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { Session } from './session'
import { Sandbox } from './sandbox'
import { ToolRegistry } from './tool-registry'

async function main(): Promise<void> {
  const runId = process.env.CHANAKYA_RUN_ID
  const taskId = process.env.CHANAKYA_TASK_ID
  const sandboxRoot = process.env.CHANAKYA_SANDBOX_ROOT

  if (!runId || !taskId || !sandboxRoot) {
    process.stderr.write(
      'subagent-mcp-stdio: missing required env vars (CHANAKYA_RUN_ID, CHANAKYA_TASK_ID, CHANAKYA_SANDBOX_ROOT)\n'
    )
    process.exit(1)
  }

  const session = new Session(runId, taskId)
  const sandbox = new Sandbox(sandboxRoot)
  const toolset = ToolRegistry.assemble(sandbox, session)

  const server = new Server(
    { name: 'chanakya-subagent', version: '1.0.0' },
    { capabilities: { tools: {} } }
  )

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: toolset.definitions().map(def => ({
      name: def.name,
      description: def.description,
      inputSchema: def.inputSchema,
    })),
  }))

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args } = req.params
    session.append('tool_call', { tool: name, input: args, ts: new Date().toISOString() })
    try {
      const result = await toolset.execute(name, args ?? {})
      session.append('tool_result', { tool: name, output: result.slice(0, 500), ts: new Date().toISOString() })
      return { content: [{ type: 'text' as const, text: result }], isError: false }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      session.append('tool_result', { tool: name, error: msg, ts: new Date().toISOString() })
      return { content: [{ type: 'text' as const, text: `Error: ${msg}` }], isError: true }
    }
  })

  const transport = new StdioServerTransport()
  await server.connect(transport)
}

main().catch((err) => {
  process.stderr.write(`subagent-mcp-stdio: fatal error: ${err}\n`)
  process.exit(1)
})

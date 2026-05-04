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
import path from 'path'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { version as pkgVersion } from '../../package.json'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { Session } from './session'
import { Sandbox } from './sandbox'
import { ToolRegistry } from './tool-registry'
import { deriveToolKind } from '../agents/adapter'

/** UUID v4 pattern */
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function die(msg: string): never {
  process.stderr.write(`subagent-mcp-stdio: ${msg}\n`)
  process.exit(1)
}

function requireEnv(name: string): string {
  const val = process.env[name]
  if (!val) die(`missing required env var: ${name}`)
  return val!
}

function validateEnvVars(): { runId: string; taskId: string; sandboxRoot: string; eventsDir: string; dbPath: string } {
  const runId = requireEnv('CHANAKYA_RUN_ID')
  const taskId = requireEnv('CHANAKYA_TASK_ID')
  const sandboxRoot = requireEnv('CHANAKYA_SANDBOX_ROOT')
  const eventsDir = requireEnv('CHANAKYA_EVENTS_DIR')
  const dbPath = requireEnv('CHANAKYA_DB_PATH')

  // Validate UUID v4 format for runId and taskId
  if (!UUID_V4_RE.test(runId)) {
    die(`CHANAKYA_RUN_ID is not a valid UUID v4: ${runId}`)
  }
  if (!UUID_V4_RE.test(taskId)) {
    die(`CHANAKYA_TASK_ID is not a valid UUID v4: ${taskId}`)
  }

  // Validate that sandboxRoot is absolute
  if (!path.isAbsolute(sandboxRoot)) {
    die(`CHANAKYA_SANDBOX_ROOT must be an absolute path, got: ${sandboxRoot}`)
  }

  // Validate that sandboxRoot is inside .chanakya/worktrees/ (prevents path traversal)
  const repoRoot = process.env.CHANAKYA_REPO_ROOT ?? process.cwd()
  const worktreesBase = path.resolve(repoRoot, '.chanakya/worktrees')
  const resolvedSandbox = path.resolve(sandboxRoot)
  const rel = path.relative(worktreesBase, resolvedSandbox)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    die(
      `CHANAKYA_SANDBOX_ROOT must be inside ${worktreesBase}, got: ${resolvedSandbox}`
    )
  }

  // Validate that eventsDir and dbPath are absolute paths
  if (!path.isAbsolute(eventsDir)) {
    die(`CHANAKYA_EVENTS_DIR must be an absolute path, got: ${eventsDir}`)
  }
  if (!path.isAbsolute(dbPath)) {
    die(`CHANAKYA_DB_PATH must be an absolute path, got: ${dbPath}`)
  }

  return { runId, taskId, sandboxRoot, eventsDir, dbPath }
}

async function main(): Promise<void> {
  const { runId, taskId, sandboxRoot } = validateEnvVars()

  const session = new Session(runId, taskId)
  const sandbox = new Sandbox(sandboxRoot)
  const toolset = ToolRegistry.assemble(sandbox, session)

  const server = new Server(
    { name: 'chanakya-subagent', version: pkgVersion },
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
    session.append('tool_call', { tool: name, input: args, toolKind: deriveToolKind(name), ts: new Date().toISOString() })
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

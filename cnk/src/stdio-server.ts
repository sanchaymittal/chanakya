/**
 * stdio MCP server. Registers three tools — dispatch, tail, cancel — and
 * forwards each call to the corresponding handler. The handler results are
 * JSON-stringified into the standard MCP `content: [{ type: 'text', text }]`
 * envelope so any compliant client can consume them.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { dispatch, type DispatchInput } from './tools/dispatch.js'
import { tail, type TailInput } from './tools/tail.js'
import { cancel, type CancelInput } from './tools/cancel.js'
import { SUPPORTED_ADAPTERS } from './adapters/index.js'

const TOOL_DEFS = [
  {
    name: 'dispatch',
    description:
      'Spawn a subagent in the named coding-agent. Returns subagentId immediately; events stream into ~/.cnk/subagents/<id>.jsonl. Poll via the `tail` tool until terminalReached is true.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        intent: {
          type: 'string',
          description: 'Natural-language task brief.',
        },
        agent: {
          type: 'string',
          enum: [...SUPPORTED_ADAPTERS],
          description: 'Target coding-agent.',
        },
        model: {
          type: 'string',
          description: 'Optional model override. Default: adapter\'s preferred.',
        },
        cwd: {
          type: 'string',
          description: 'Working directory for the worker. Default: server cwd.',
        },
        permissionMode: {
          type: 'string',
          enum: ['default', 'plan', 'acceptEdits', 'bypassPermissions'],
          description: 'Permission mode for claude-code and opencode adapters. Default: bypassPermissions.',
        },
        sandboxMode: {
          type: 'string',
          enum: ['read-only', 'workspace-write', 'danger-full-access'],
          description: 'Sandbox mode for the codex adapter. Default: workspace-write.',
        },
      },
      required: ['intent', 'agent'],
    },
  },
  {
    name: 'tail',
    description:
      'Cursor-poll events for a subagent. Returns events with id > since, up to limit (default 100, max 1000). terminalReached=true once a `done` or `error` event has been written for the subagent.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        subagentId: { type: 'string' },
        since: {
          type: 'number',
          description: 'Last event id seen. Default 0 (return all).',
        },
        limit: { type: 'number', description: 'Max events. Default 100.' },
      },
      required: ['subagentId'],
    },
  },
  {
    name: 'cancel',
    description:
      'Abort an in-flight subagent. Writes a terminal `error` event recording the reason, then aborts the adapter. ok=false + alreadyTerminal=true when the subagent is unknown or already finished.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        subagentId: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['subagentId'],
    },
  },
]

export async function startServer(): Promise<void> {
  const server = new Server(
    { name: 'cnk', version: '0.0.1' },
    { capabilities: { tools: {} } },
  )

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOL_DEFS,
  }))

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args } = req.params
    const input = (args ?? {}) as Record<string, unknown>
    try {
      let result: unknown
      switch (name) {
        case 'dispatch':
          result = dispatch(input as unknown as DispatchInput)
          break
        case 'tail':
          result = tail(input as unknown as TailInput)
          break
        case 'cancel':
          result = cancel(input as unknown as CancelInput)
          break
        default:
          throw new Error(`unknown tool: ${name}`)
      }
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result) }],
        isError: false,
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        content: [
          { type: 'text' as const, text: JSON.stringify({ error: msg }) },
        ],
        isError: true,
      }
    }
  })

  const transport = new StdioServerTransport()
  await server.connect(transport)
}

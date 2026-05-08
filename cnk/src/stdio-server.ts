/**
 * stdio MCP server. Registers three tools — dispatch, tail, cancel — and
 * forwards each call to the corresponding handler. The handler results are
 * JSON-stringified into the standard MCP `content: [{ type: 'text', text }]`
 * envelope so any compliant client can consume them.
 */

import path from 'node:path'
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

const VALID_PERMISSION_MODES = ['default', 'plan', 'acceptEdits', 'bypassPermissions'] as const
const VALID_SANDBOX_MODES = ['read-only', 'workspace-write', 'danger-full-access'] as const
const INTENT_MAX_BYTES = 262144 // 256 KB

/**
 * Validate and coerce raw MCP args for the `dispatch` tool.
 * Throws with a descriptive message on any violation so the server
 * can return an isError=true response to the MCP client.
 */
export function validateDispatchInput(args: Record<string, unknown>): DispatchInput {
  // intent — required, non-empty, max 256 KB
  if (typeof args['intent'] !== 'string' || args['intent'].length === 0) {
    throw new Error('intent must be a non-empty string')
  }
  if (args['intent'].length > INTENT_MAX_BYTES) {
    throw new Error(`intent exceeds maximum length of ${INTENT_MAX_BYTES} characters`)
  }

  // agent — required, must be one of SUPPORTED_ADAPTERS
  if (typeof args['agent'] !== 'string' || !(SUPPORTED_ADAPTERS as readonly string[]).includes(args['agent'])) {
    throw new Error(`agent must be one of: ${SUPPORTED_ADAPTERS.join(', ')}`)
  }

  // cwd — optional, must be absolute and must not contain '..'
  if (args['cwd'] !== undefined) {
    if (typeof args['cwd'] !== 'string') {
      throw new Error('cwd must be a string')
    }
    if (args['cwd'].includes('..') || !path.isAbsolute(args['cwd'])) {
      throw new Error('cwd must be an absolute path and must not contain ".."')
    }
  }

  // permissionMode — optional enum
  if (args['permissionMode'] !== undefined) {
    if (!(VALID_PERMISSION_MODES as readonly string[]).includes(args['permissionMode'] as string)) {
      throw new Error(`permissionMode must be one of: ${VALID_PERMISSION_MODES.join(', ')}`)
    }
  }

  // sandboxMode — optional enum
  if (args['sandboxMode'] !== undefined) {
    if (!(VALID_SANDBOX_MODES as readonly string[]).includes(args['sandboxMode'] as string)) {
      throw new Error(`sandboxMode must be one of: ${VALID_SANDBOX_MODES.join(', ')}`)
    }
  }

  return args as unknown as DispatchInput
}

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
          result = dispatch(validateDispatchInput(input))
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

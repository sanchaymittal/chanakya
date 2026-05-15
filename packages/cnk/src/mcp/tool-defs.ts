import path from 'node:path'
import { type DispatchInput } from '../tools/dispatch.js'
import { SUPPORTED_ADAPTERS } from '../adapters/index.js'
import { EFFORT_ORDER } from '../adapters/catalog.js'

const VALID_PERMISSION_MODES = ['default', 'plan', 'acceptEdits', 'bypassPermissions'] as const
const VALID_SANDBOX_MODES = ['read-only', 'workspace-write', 'danger-full-access'] as const
const INTENT_MAX_BYTES = 262144 // 256 KB

export function validateDispatchInput(args: Record<string, unknown>): DispatchInput {
  if (typeof args['intent'] !== 'string' || args['intent'].length === 0) {
    throw new Error('intent must be a non-empty string')
  }
  if (args['intent'].length > INTENT_MAX_BYTES) {
    throw new Error(`intent exceeds maximum length of ${INTENT_MAX_BYTES} characters`)
  }
  if (typeof args['agent'] !== 'string' || !(SUPPORTED_ADAPTERS as readonly string[]).includes(args['agent'])) {
    throw new Error(`agent must be one of: ${SUPPORTED_ADAPTERS.join(', ')}`)
  }
  if (args['cwd'] !== undefined) {
    if (typeof args['cwd'] !== 'string') {
      throw new Error('cwd must be a string')
    }
    if (args['cwd'].includes('..') || !path.isAbsolute(args['cwd'])) {
      throw new Error('cwd must be an absolute path and must not contain ".."')
    }
  }
  if (args['permissionMode'] !== undefined) {
    if (!(VALID_PERMISSION_MODES as readonly string[]).includes(args['permissionMode'] as string)) {
      throw new Error(`permissionMode must be one of: ${VALID_PERMISSION_MODES.join(', ')}`)
    }
  }
  if (args['sandboxMode'] !== undefined) {
    if (!(VALID_SANDBOX_MODES as readonly string[]).includes(args['sandboxMode'] as string)) {
      throw new Error(`sandboxMode must be one of: ${VALID_SANDBOX_MODES.join(', ')}`)
    }
  }
  if (args['effort'] !== undefined) {
    if (!(EFFORT_ORDER as readonly string[]).includes(args['effort'] as string)) {
      throw new Error(`effort must be one of: ${EFFORT_ORDER.join(', ')}`)
    }
  }
  // Trust boundary — strip ALL underscore-prefixed fields. These are
  // internal flags (e.g. _subagentId, _skipSetup, _inProcess, _adapterOptions)
  // used by trusted internal callers (spawn-runner spawning a child, tests
  // injecting mock options). Untrusted UDS/CLI/MCP callers must not be able
  // to set them — _subagentId would let them target another subagent's
  // JSONL, _skipSetup would skip audit-trail events, _inProcess would
  // bypass spec §6.2 detached spawn.
  const cleaned: Record<string, unknown> = {}
  for (const k of Object.keys(args)) {
    if (!k.startsWith('_')) cleaned[k] = args[k]
  }
  // Notify is required at the trust boundary — orchestrators MUST commit to a
  // push-delivery target so the inbound channel is owned by the harness/OS,
  // not a polling loop burning model tokens.
  if (!Array.isArray(cleaned.notify) || cleaned.notify.length === 0) {
    throw new Error(
      'notify[] required: pass at least one NotifyTarget {kind:"exec",cmd} | {kind:"file",path} — orchestrators MUST use push delivery (zero-token-burn architecture). Prefer exec for true push.',
    )
  }
  return cleaned as unknown as DispatchInput
}

export const TOOL_DEFS = [
  {
    name: 'dispatch',
    description:
      'Spawn a subagent in the named coding-agent. Non-blocking: returns {subagentId} immediately; the daemon runs the worker in a detached pump. ' +
      'TERMINAL DELIVERY: caller MUST pass at least one NotifyTarget in `notify[]` (push). The daemon writes a CloudEvents terminal envelope to each on `done`/`error`. ' +
      'Caller burns ZERO model tokens between dispatch and terminal — the inbound channel is owned by the harness/OS (file write or exec spawn). ' +
      'Echo `parentContext` ({harness,sessionId,callId,...}) so the terminal envelope can be correlated by the harness wake-hook. ' +
      'Use `tail` ONLY for human/CLI debugging or when streaming progress to a TTY — orchestrators MUST NOT poll.',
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
        effort: {
          type: 'string',
          enum: [...EFFORT_ORDER],
          description: 'Optional effort tier for automatic model selection when `model` is omitted.',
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
        notify: {
          type: 'array',
          minItems: 1,
          description:
            'Per-dispatch transient subscriptions (oneShot, filtered to terminal events of this subagent). Required: at least one entry. ' +
            'Each entry is a NotifyTarget. Prefer exec (true push). ' +
            '`{kind:"exec", cmd:"/abs/hook", args?:string[], env?:Record<string,string>}` (spawn cmd with envelope on stdin) | ' +
            '`{kind:"file", path:"/abs/inbox.ndjson"}` (append CE envelope; consumer poll-detects). ' +
            'cmd must be absolute or PATH-resolvable; relative paths and `..` are rejected.',
          items: {
            type: 'object',
            oneOf: [
              { properties: { kind: { const: 'exec' }, cmd: { type: 'string' }, args: { type: 'array', items: { type: 'string' } }, env: { type: 'object' } }, required: ['kind', 'cmd'] },
              { properties: { kind: { const: 'file' }, path: { type: 'string' } }, required: ['kind', 'path'] },
            ],
          },
        },
        parentContext: {
          type: 'object',
          description:
            'Opaque metadata echoed verbatim in the terminal CE envelope so the harness can correlate the wake-up to the originating session/call. ' +
            'Conventionally `{harness, sessionId, callId}`; harness-specific fields allowed.',
        },
      },
      required: ['intent', 'agent', 'notify'],
    },
  },
  {
    name: 'tail',
    description:
      'DEBUG / CLI-streaming use only. Cursor-poll events for a subagent. ' +
      'Orchestrator/agentic callers MUST NOT use this for terminal-event detection — pass `notify[]` to dispatch instead (zero-token-burn push). ' +
      'Returns events with id > since, up to limit (default 100, max 1000). terminalReached=true once a `done` or `error` event has been written for the subagent.',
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
  {
    name: 'subscribe',
    description:
      'Register a persistent subscription for cnk events. Returns subId + signingKey (returned ONCE; persist on caller side). filter is a CESQL-subset string (spec §4.4).',
    inputSchema: {
      type: 'object' as const,
      properties: {
        filter: { type: 'string' },
        target: { type: 'object' },
        mode: { type: 'string', enum: ['structured', 'binary'] },
        signed: { type: 'boolean' },
        oneShot: { type: 'boolean' },
        expiresAt: { type: 'string' },
        consumerLabel: { type: 'string' },
      },
      required: ['filter', 'target'],
    },
  },
  {
    name: 'unsubscribe',
    description: 'Remove a subscription. Returns ok:false on unknown subId.',
    inputSchema: {
      type: 'object' as const,
      properties: { subId: { type: 'string' } },
      required: ['subId'],
    },
  },
  {
    name: 'list_subscriptions',
    description: 'List all active + quarantined subscriptions; signingKey is never returned.',
    inputSchema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'sub_ping',
    description: 'Refresh lastSeenAt for a sub without delivering events. Used by long-lived subscribers to signal liveness.',
    inputSchema: {
      type: 'object' as const,
      properties: { subId: { type: 'string' } },
      required: ['subId'],
    },
  },
  {
    name: 'rotate_signing_key',
    description: 'Issue a new HMAC signing key for a sub; old key remains valid for ~5 minutes (spec §6.4).',
    inputSchema: {
      type: 'object' as const,
      properties: { subId: { type: 'string' } },
      required: ['subId'],
    },
  },
]

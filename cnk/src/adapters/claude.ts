/**
 * Claude Code adapter — wraps @anthropic-ai/claude-agent-sdk in-process.
 * Auth: OAuth subscription auto-discovered from ~/.claude/. No API key.
 *
 * The SDK's `query()` returns an AsyncIterable<SDKMessage>. We translate
 * each SDKMessage into zero or more chanakya AgentEvents and yield them.
 */

import type {
  AgentAdapter,
  AgentAdapterStartArgs,
  AgentEvent,
} from '../adapter.js'

export interface ClaudeAdapterOptions {
  permissionMode?: 'default' | 'plan' | 'acceptEdits' | 'bypassPermissions'
}

/**
 * Build the options bag passed to sdk.query() (excluding abortController which
 * is a live object). Extracted for unit tests — callers should spread the result
 * and add `abortController` themselves.
 */
export function buildClaudeQueryOptions(
  opts: ClaudeAdapterOptions,
  args: Pick<AgentAdapterStartArgs, 'cwd' | 'model'>,
): { cwd: string; model: string; permissionMode: NonNullable<ClaudeAdapterOptions['permissionMode']>; allowDangerouslySkipPermissions: boolean } {
  const mode = opts.permissionMode ?? 'bypassPermissions'
  return {
    cwd: args.cwd,
    model: args.model || 'claude-sonnet-4-6',
    permissionMode: mode,
    // Only skip permission prompts when bypassing all permissions.
    // Other modes (plan, acceptEdits, default) must NOT set this or they get
    // silently overridden to full-bypass.
    allowDangerouslySkipPermissions: mode === 'bypassPermissions',
  }
}

const DEFAULT_MODELS = [
  'claude-haiku-4-5-20251001',
  'claude-sonnet-4-6',
  'claude-opus-4-6',
] as const

export class ClaudeAgentAdapter implements AgentAdapter {
  readonly name = 'claude-code' as const

  private _abort: AbortController | null = null

  constructor(private readonly _options: ClaudeAdapterOptions = {}) {}

  supportedModels(): readonly string[] {
    return DEFAULT_MODELS
  }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    this._abort = new AbortController()
    const ac = this._abort
    args.signal?.addEventListener('abort', () => ac.abort(), { once: true })

    yield { type: 'agent_init_started' }

    let q: AsyncIterable<unknown>
    try {
      const sdk = await import('@anthropic-ai/claude-agent-sdk')
      q = sdk.query({
        prompt: args.intent,
        options: {
          ...buildClaudeQueryOptions(this._options, args),
          abortController: ac,
        },
      })
      yield { type: 'agent_init_ok' }
    } catch (err: unknown) {
      yield {
        type: 'agent_init_failed',
        reason: err instanceof Error ? err.message : String(err),
      }
      return
    }

    // SDK emits multiple `assistant` SDKMessages per turn sharing one messageId
    // (message_start, deltas, message_stop). Only the final emit carries the full
    // output_tokens + stop_reason. Buffer last-seen usage per messageId; flush
    // when a new messageId arrives or on done/error. This avoids both the
    // first-writer dedup bug (truncates output_tokens to ~0) and the strict
    // stopReason gate bug (silently drops all usage if SDK omits stop_reason).
    const lastUsageByMessageId = new Map<string, AgentEvent>()
    const flushUsage = function* (this: void): Generator<AgentEvent> {
      for (const u of lastUsageByMessageId.values()) yield u
      lastUsageByMessageId.clear()
    }
    try {
      for await (const msg of q) {
        if (ac.signal.aborted) {
          yield* flushUsage()
          yield {
            type: 'error',
            kind: 'unknown',
            message: 'cancelled',
            retryable: false,
          }
          return
        }
        for (const evt of translateSDKMessage(msg)) {
          if (evt.type === 'usage' && evt.messageId) {
            // Keep-last-writer per messageId. Final SDKMessage for that msgId
            // overwrites earlier partials so we record the full output_tokens.
            lastUsageByMessageId.set(evt.messageId, evt)
            continue
          }
          if (evt.type === 'done' || evt.type === 'error') {
            yield* flushUsage()
            yield evt
            return
          }
          yield evt
        }
      }
      yield* flushUsage()
      yield { type: 'done', summary: '' }
    } catch (err: unknown) {
      yield* flushUsage()
      yield {
        type: 'error',
        kind: 'unknown',
        message: err instanceof Error ? err.message : String(err),
        retryable: false,
      }
    }
  }

  async cancel(): Promise<void> {
    this._abort?.abort()
  }
}

/**
 * Translate one SDKMessage into zero or more cnk AgentEvents.
 * Exported for unit tests.
 */
export function translateSDKMessage(msg: unknown): AgentEvent[] {
  if (!msg || typeof msg !== 'object') return []
  const m = msg as Record<string, unknown>
  if (typeof m.type !== 'string') return []

  if (m.type === 'assistant') {
    const events: AgentEvent[] = []
    if (typeof m.error === 'string') {
      events.push(translateAssistantError(m.error))
      return events
    }
    const betaMsg = m.message as Record<string, unknown> | undefined
    if (!betaMsg) return []

    const usage = betaMsg.usage as Record<string, unknown> | undefined
    if (usage) {
      const cc = (usage.cache_creation as Record<string, unknown> | undefined) ?? undefined
      events.push({
        type: 'usage',
        inputTokens: Number(usage.input_tokens ?? 0),
        outputTokens: Number(usage.output_tokens ?? 0),
        cachedTokens: Number(usage.cache_read_input_tokens ?? 0),
        cacheCreationInputTokens: Number(usage.cache_creation_input_tokens ?? 0),
        ephemeral5mInputTokens: cc ? Number(cc.ephemeral_5m_input_tokens ?? 0) : 0,
        ephemeral1hInputTokens: cc ? Number(cc.ephemeral_1h_input_tokens ?? 0) : 0,
        model: typeof betaMsg.model === 'string' ? betaMsg.model : undefined,
        messageId: typeof betaMsg.id === 'string' ? betaMsg.id : undefined,
        stopReason: typeof betaMsg.stop_reason === 'string' ? betaMsg.stop_reason : undefined,
        serviceTier: typeof usage.service_tier === 'string' ? usage.service_tier : undefined,
        speed: typeof usage.speed === 'string' ? usage.speed : undefined,
        serverToolUse: usage.server_tool_use as { web_search_requests?: number; web_fetch_requests?: number } | undefined,
      })
    }

    const content = (betaMsg.content as unknown[]) ?? []
    for (const block of content) {
      if (!block || typeof block !== 'object') continue
      const b = block as Record<string, unknown>
      if (b.type === 'text') {
        const text = String(b.text ?? '')
        if (text) events.push({ type: 'message', text })
      } else if (b.type === 'tool_use' || b.type === 'mcp_tool_use') {
        events.push({
          type: 'tool_call',
          name: String(b.name ?? ''),
          args: (b.input as Record<string, unknown>) ?? {},
          callId: String(b.id ?? ''),
        })
      }
    }
    return events
  }

  if (m.type === 'user') {
    const events: AgentEvent[] = []
    const userMsg = m.message as Record<string, unknown> | undefined
    const content = ((userMsg?.content ?? m.content) as unknown[]) ?? []
    for (const block of content) {
      if (!block || typeof block !== 'object') continue
      const b = block as Record<string, unknown>
      if (b.type === 'text') {
        const text = String(b.text ?? '')
        if (text) events.push({ type: 'message', text })
      } else if (b.type === 'tool_result') {
        events.push({
          type: 'tool_result',
          callId: String(b.tool_use_id ?? ''),
          result: b.content,
          isError: b.is_error === true,
        })
      }
    }
    return events
  }

  if (m.type === 'result') {
    // Per-turn `assistant` SDK messages already carry usage tagged with messageId.
    // The `result` SDK message is a session-aggregate that re-reports the last turn's
    // usage WITHOUT a messageId — emitting it would double-bill the last call. Drop it.
    const summary = String(m.result ?? '')
    return [{ type: 'done', summary }]
  }

  if (m.type === 'auth_status') {
    if (m.isAuthenticating === true) {
      return [{ type: 'thought', text: 'Authenticating...' }]
    }
    return []
  }

  return []
}

function translateAssistantError(error: string): AgentEvent {
  switch (error) {
    case 'authentication_failed':
    case 'oauth_org_not_allowed':
    case 'billing_error':
      return { type: 'error', kind: 'auth', message: error, retryable: false }
    case 'rate_limit':
      return {
        type: 'error',
        kind: 'rate_limit',
        message: error,
        retryable: true,
        retryAfterMs: 60_000,
      }
    case 'server_error':
      return { type: 'error', kind: 'transient', message: error, retryable: true }
    case 'max_output_tokens':
      return {
        type: 'error',
        kind: 'context_overflow',
        message: error,
        retryable: false,
      }
    default:
      return { type: 'error', kind: 'unknown', message: error, retryable: false }
  }
}

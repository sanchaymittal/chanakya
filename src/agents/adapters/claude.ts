// src/agents/adapters/claude.ts
//
// Claude SDK adapter — drives @anthropic-ai/claude-agent-sdk directly (in-process) // CI-allow-literal
// instead of shelling out via API key. The SDK wraps the local `claude` CLI binary,
// picking up the user's OAuth subscription from ~/.claude/ automatically.
// No ANTHROPIC_API_KEY needed.
//
// CI-allow-literal — adapter must invoke Claude SDK with model strings;
// registry-driven catalog cannot abstract the SDK call shape.

import { query } from '@anthropic-ai/claude-agent-sdk' // CI-allow-literal
import type {
  SDKMessage,
  SDKAssistantMessage,
  SDKResultMessage,
  SDKAuthStatusMessage,
} from '@anthropic-ai/claude-agent-sdk' // CI-allow-literal
import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent, QuotaState } from '../adapter'

export interface ClaudeAdapterOptions {
  // No API key needed — OAuth subscription auth via local claude CLI
}

// CI-allow-literal — adapter must invoke Claude SDK with model strings;
// registry-driven catalog cannot abstract the SDK call shape.
const DEFAULT_SUPPORTED_MODELS = [
  'claude-haiku-4-5-20251001', // CI-allow-literal
  'claude-sonnet-4-6',         // CI-allow-literal
  'claude-opus-4-6',           // CI-allow-literal
] as const

export class ClaudeAgentAdapter implements AgentAdapter {
  readonly name = 'claude-code' as const // CI-allow-literal

  private _abort: AbortController | null = null

  constructor(private readonly options: ClaudeAdapterOptions = {}) {}

  supportedModels(): readonly string[] { return DEFAULT_SUPPORTED_MODELS }

  async quota(): Promise<QuotaState> {
    // No quota probe — OAuth subscription has no usage API.
    return { remaining: 'unknown', healthy: true }
  }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    this._abort = new AbortController()
    const abortController = this._abort

    // Wire external signal → internal abort
    if (args.signal) {
      args.signal.addEventListener('abort', () => abortController.abort(), { once: true })
    }

    // F3: init events on this adapter are decorative — `query()` from
    // @anthropic-ai/claude-agent-sdk is lazy/synchronous (returns an async // CI-allow-literal
    // iterable without dialing the SDK), so the surrounding try/catch only
    // catches a same-tick throw. Real init readiness is asserted by the
    // first SDKMessage from the iterator, not by `agent_init_ok` here.
    yield { type: 'agent_init_started' }

    let q
    try {
      q = query({
        prompt: args.intent,
        options: {
          cwd: args.sandboxRoot,
          model: args.model || 'claude-sonnet-4-6', // CI-allow-literal
          abortController,
          permissionMode: 'bypassPermissions',
          allowDangerouslySkipPermissions: true, // required when permissionMode === 'bypassPermissions'
          mcpServers: args.mcpServerUrl
            ? { chanakya: { type: 'http', url: args.mcpServerUrl } }
            : undefined,
        },
      })
      yield { type: 'agent_init_ok' }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      yield { type: 'agent_init_failed', reason: msg }
      return
    }

    try {
      for await (const msg of q) {
        if (abortController.signal.aborted) {
          yield { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
          return
        }
        const events = translateSDKMessage(msg)
        for (const evt of events) {
          yield evt
          if (evt.type === 'done' || evt.type === 'error') return
        }
      }
      // Stream ended without result message — synthesize done
      yield { type: 'done', summary: '' }
    } catch (err: unknown) {
      yield translateSDKError(err)
    }
  }

  async cancel(): Promise<void> {
    this._abort?.abort()
  }
}

/**
 * Translate a single SDKMessage into zero or more chanakya AgentEvents.
 * Exported for unit testing.
 */
export function translateSDKMessage(msg: SDKMessage): AgentEvent[] {
  if (!msg || typeof (msg as any).type !== 'string') return []

  // Assistant message — extract text, tool_use, and usage blocks
  if (msg.type === 'assistant') {
    const assistantMsg = msg as SDKAssistantMessage
    const events: AgentEvent[] = []

    // Error on the assistant message itself
    if (assistantMsg.error) {
      return [translateAssistantError(assistantMsg.error)]
    }

    const betaMsg = assistantMsg.message
    if (!betaMsg) return []

    // Emit usage if present
    if (betaMsg.usage) {
      const u = betaMsg.usage
      events.push({
        type: 'usage',
        inputTokens: Number(u.input_tokens ?? 0),
        outputTokens: Number(u.output_tokens ?? 0),
        cachedTokens: Number(u.cache_read_input_tokens ?? 0),
      })
    }

    // Walk content blocks
    for (const block of betaMsg.content ?? []) {
      if ((block as any).type === 'text') {
        const text = String((block as any).text ?? '')
        if (text) events.push({ type: 'message', text })
      } else if ((block as any).type === 'tool_use') {
        events.push({
          type: 'tool_call',
          name: String((block as any).name ?? ''),
          args: ((block as any).input as Record<string, unknown>) ?? {},
          callId: String((block as any).id ?? ''),
        })
      }
      // mcp_tool_use (beta) — same shape
      else if ((block as any).type === 'mcp_tool_use') {
        events.push({
          type: 'tool_call',
          name: String((block as any).name ?? ''),
          args: ((block as any).input as Record<string, unknown>) ?? {},
          callId: String((block as any).id ?? ''),
        })
      }
    }

    return events
  }

  // Result message (terminal event from the SDK)
  if (msg.type === 'result') {
    const resultMsg = msg as SDKResultMessage
    // Emit final usage from result if available
    const events: AgentEvent[] = []
    if ('usage' in resultMsg && resultMsg.usage) {
      const u = (resultMsg as any).usage
      events.push({
        type: 'usage',
        inputTokens: Number(u.input_tokens ?? 0),
        outputTokens: Number(u.output_tokens ?? 0),
        cachedTokens: Number(u.cache_read_input_tokens ?? 0),
      })
    }
    const summary = 'result' in resultMsg ? String((resultMsg as any).result ?? '') : ''
    events.push({ type: 'done', summary })
    return events
  }

  // Auth status — yield a low-priority thought when authenticating
  if (msg.type === 'auth_status') {
    const authMsg = msg as SDKAuthStatusMessage
    if (authMsg.isAuthenticating) {
      return [{ type: 'thought', text: 'Authenticating...' }]
    }
    return []
  }

  // SDKUserMessage and all other types — ignore
  return []
}

/**
 * Map SDKAssistantMessageError strings to chanakya error events.
 */
function translateAssistantError(
  error: 'authentication_failed' | 'oauth_org_not_allowed' | 'billing_error' | 'rate_limit' | 'invalid_request' | 'server_error' | 'unknown' | 'max_output_tokens',
): AgentEvent {
  switch (error) {
    case 'authentication_failed':
    case 'oauth_org_not_allowed':
    case 'billing_error':
      return { type: 'error', kind: 'auth', message: error, retryable: false }
    case 'rate_limit':
      return { type: 'error', kind: 'rate_limit', message: error, retryable: true, retryAfterMs: 60_000 }
    case 'server_error':
      return { type: 'error', kind: 'transient', message: error, retryable: true }
    case 'max_output_tokens':
      return { type: 'error', kind: 'context_overflow', message: error, retryable: false }
    case 'invalid_request':
    case 'unknown':
    default:
      return { type: 'error', kind: 'unknown', message: error, retryable: false }
  }
}

/**
 * Translate an unexpected thrown error into a chanakya AgentEvent.
 * Exported for unit testing.
 */
export function translateSDKError(err: unknown): AgentEvent {
  const msg = err instanceof Error ? err.message : String(err)
  return { type: 'error', kind: 'unknown', message: msg, retryable: false }
}

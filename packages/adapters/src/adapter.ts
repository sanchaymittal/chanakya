/**
 * AgentAdapter contract. Every supported coding-agent backend implements this
 * interface; the cnk dispatch tool drives the AsyncIterable returned by `start`
 * and writes each AgentEvent as one JSONL line under ~/.cnk/subagents/<id>.jsonl.
 */

import type { SkillManifestEntry } from './shared.js'
import type { SubagentSpec, AppliedSpec } from './spec.js'

export interface QuotaState {
  remaining: number | 'unknown'
  resetAt?: Date
  healthy: boolean
}

export type AgentErrorKind =
  | 'rate_limit'
  | 'context_overflow'
  | 'content_filter'
  | 'auth'
  | 'model_not_found'
  | 'transient'
  | 'unknown'

export type AgentEvent =
  | { type: 'thought'; text: string }
  | { type: 'agent_init_started' }
  | { type: 'agent_init_ok' }
  | { type: 'agent_init_failed'; reason: string }
  | { type: 'tool_call'; name: string; args: Record<string, unknown>; callId: string }
  | { type: 'tool_result'; callId: string; result: unknown; isError?: boolean }
  | { type: 'message'; text: string }
  | {
      type: 'usage'
      inputTokens: number
      outputTokens: number
      cachedTokens: number
      cacheCreationInputTokens?: number
      ephemeral5mInputTokens?: number
      ephemeral1hInputTokens?: number
      reasoningOutputTokens?: number
      model?: string
      messageId?: string
      stopReason?: string
      serviceTier?: string
      speed?: string
      serverToolUse?: { web_search_requests?: number; web_fetch_requests?: number }
      sessionLevel?: boolean
      sessionId?: string
      costUsd?: number
      durationMs?: number
      durationApiMs?: number
      numTurns?: number
    }
  | { type: 'done'; summary: string }
  | { type: 'error'; kind: AgentErrorKind; message: string; retryable: boolean; retryAfterMs?: number }

export type AdapterSignalFidelity =
  | 'native'
  | 'synthetic'
  | 'estimated'
  | 'unsupported'

export type AdapterUsageScope = 'session' | 'turn' | 'none'

export interface AdapterStreamContract {
  readonly version: 1
  readonly transport: 'sdk' | 'cli-jsonl' | 'cli-text' | 'library' | 'synthetic'
  readonly eventFidelity: {
    readonly message: AdapterSignalFidelity
    readonly thought: AdapterSignalFidelity
    readonly toolCall: AdapterSignalFidelity
    readonly toolResult: AdapterSignalFidelity
    readonly usage: AdapterSignalFidelity
    readonly terminal: AdapterSignalFidelity
  }
  readonly usage: {
    readonly scope: AdapterUsageScope
    readonly source: string
    readonly terminalOrder: 'before-terminal' | 'not-guaranteed' | 'none'
  }
  readonly knownLimitations: readonly string[]
}

export interface AgentAdapterStartArgs {
  intent: string
  model?: string
  cwd: string
  signal?: AbortSignal
  /**
   * Capability descriptor for skills available to the parent harness.
   *
   * Adapters may use this to provide provider-native access when the target
   * harness supports it. The daemon must not turn this into prompt text; doing
   * so hides integration gaps and burns child context.
   */
  skillManifest?: readonly SkillManifestEntry[]
  /**
   * Subagent configuration the adapter routes to its native mechanism.
   * Optional: when omitted, the adapter behaves exactly as before.
   * See docs/research/50-ideal-subagent-contract-design.md.
   */
  spec?: SubagentSpec
}

export interface AgentAdapter {
  readonly name: string
  supportedModels(): readonly string[]
  start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent>
  cancel(): Promise<void>
  /**
   * Pure preview of what this adapter would honor for `spec` — no side effects,
   * no process launch. Adapters that omit it are treated as all-unsupported.
   */
  planSpec?(spec: SubagentSpec | undefined, args: AgentAdapterStartArgs): AppliedSpec
}

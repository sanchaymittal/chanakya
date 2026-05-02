/**
 * ModelId — agent-prefixed model identifier so the orchestrator scorer can
 * score (agent, model) tuples without ambiguity.
 *
 * Format: `<adapter-name>:<provider>/<model>` for tier-A / tier-B; `<adapter-name>:<model>` for legacy.
 *   Examples (CI-allow-literal — illustrative only):
 *     opencode:anthropic/claude-sonnet-4-5  (CI-allow-literal)
 *     codex:gpt-5                            (CI-allow-literal)
 *     gemini:gemini-3.1-pro-preview          (CI-allow-literal)
 *     antigravity:antigravity-claude-sonnet-4-6 (CI-allow-literal)
 */
export type ModelId = string

export interface QuotaState {
  remaining: number | 'unknown'
  resetAt?: Date
  healthy: boolean
}

export type AgentEvent =
  | { type: 'thought'; text: string }
  | { type: 'tool_call'; name: string; args: Record<string, unknown>; callId: string }
  | { type: 'tool_result'; callId: string; result: unknown }
  | { type: 'message'; text: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number; cachedTokens: number }
  | { type: 'done'; summary: string }
  | { type: 'error'; kind: AgentErrorKind; message: string; retryable: boolean; retryAfterMs?: number }

export type AgentErrorKind =
  | 'rate_limit'
  | 'context_overflow'
  | 'content_filter'
  | 'auth'
  | 'transient'
  | 'unknown'

export interface AgentAdapterStartArgs {
  intent: string
  model: ModelId
  sandboxRoot: string
  mcpServerUrl?: string
  tools?: readonly string[]
  signal?: AbortSignal
}

export interface AgentAdapter {
  readonly name: string
  supportedModels(): readonly string[]
  quota(): Promise<QuotaState>
  start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent>
  cancel(): Promise<void>
}

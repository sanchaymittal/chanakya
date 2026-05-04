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

export type ToolKind = 'bash' | 'file_change' | 'mcp' | 'web_search' | 'reasoning' | 'unknown'

export type AgentEvent =
  | { type: 'thought'; text: string }
  | { type: 'agent_init_started' }
  | { type: 'agent_init_ok' }
  | { type: 'agent_init_failed'; reason: string }
  | { type: 'tool_call'; name: string; args: Record<string, unknown>; callId: string; toolKind?: ToolKind }
  | { type: 'tool_result'; callId: string; result: unknown }
  | { type: 'message'; text: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number; cachedTokens: number }
  | { type: 'done'; summary: string }
  | { type: 'error'; kind: AgentErrorKind; message: string; retryable: boolean; retryAfterMs?: number }

/**
 * Derive a coarse tool-kind discriminator from a tool's name. Adapters that
 * emit tool_call events without an explicit toolKind get classified by name
 * pattern. Adapters with richer source info (e.g. opencode's `part.kind`)
 * may override by populating `evt.toolKind` directly.
 */
export function deriveToolKind(name: string): ToolKind {
  const n = name.toLowerCase()
  if (n === 'bash' || n === 'shell' || n === 'run_shell_command' || n === 'shell_exec') return 'bash'
  if (n === 'file_change' || n === 'replace' || n === 'write_file' || n === 'edit' || n === 'str_replace_editor' || n.startsWith('write_') || n.startsWith('edit_')) return 'file_change'
  if (n === 'web_search' || n === 'web_fetch') return 'web_search'
  if (n === 'reasoning' || n === 'think') return 'reasoning'
  // MCP tool names appear in two formats: codex's `server.tool` and Claude
  // Code's `mcp__server__tool` (the latter is what chanakya's host MCP wires up).
  // The dot-form requires a single namespace + non-empty name to avoid mis-classifying
  // version strings like `1.2.3` or stray-dot tokens like `.local`.
  if (n.startsWith('mcp__')) return 'mcp'
  if (n.includes('.')) {
    const parts = n.split('.')
    if (parts.length === 2 && parts[0]!.length > 0 && parts[1]!.length > 0) return 'mcp'
  }
  return 'unknown'
}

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

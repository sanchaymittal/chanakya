export type Phase = 'init' | 'tool' | 'thinking'

export interface SubagentPid {
  subagentId: string
  pid: number
  adapter: string
  startedAt: number
}

export interface UsageEvent {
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

export type AgentEvent =
  | { type: 'thought'; text?: string }
  | { type: 'agent_init_started' }
  | { type: 'agent_init_ok' }
  | { type: 'agent_init_failed'; reason?: string }
  | { type: 'tool_call'; name?: string; args?: Record<string, unknown>; callId: string }
  | { type: 'tool_result'; callId: string; result?: unknown; isError?: boolean }
  | { type: 'user_prompt'; text: string }
  | { type: 'message'; text?: string; role?: string; adapter?: string; model?: string }
  | UsageEvent
  | { type: 'done'; summary?: string }
  | { type: 'error'; message?: string }
  | { type: 'subagent_started'; agent: string; model?: string; cwd: string; intent?: string; parentContext?: ParentContextSummary }

export interface RenderRow {
  adapter: string
  wallSec: number
  ageSec: number
  phase: Phase
}

export interface RenderOpts {
  maxCols: number
  color: boolean
}

export type HistoryPhase = 'done' | 'error' | 'cancelled' | 'running' | 'unknown'

export interface ParentContextSummary {
  harness?: string
  sessionId?: string
  callId?: string
}

export interface HistoryRow {
  subagentId: string
  adapter: string           // derived from subagent_started.agent in tail; falls back to 'unknown'
  model?: string
  phase: HistoryPhase
  startedAt: number         // file mtime/ctime in ms (AgentEvent has no .ts field)
  lastEventTs: string | null  // from lastEventTs(), reads JSONL wrapper.ts
  wallSec: number           // (last - started) / 1000 if last else 0
  intent?: string
  parentContext?: ParentContextSummary
}

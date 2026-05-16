export type Phase = 'init' | 'tool' | 'thinking'

export interface SubagentPid {
  subagentId: string
  pid: number
  adapter: string
  startedAt: number
}

export interface UsageEvent {
  type: 'usage'
  inputTokens?: number
  outputTokens?: number
  cachedTokens?: number
}

export type AgentEvent =
  | { type: 'thought'; text?: string }
  | { type: 'agent_init_started' }
  | { type: 'agent_init_ok' }
  | { type: 'agent_init_failed'; reason?: string }
  | { type: 'tool_call'; name?: string; callId: string }
  | { type: 'tool_result'; callId: string }
  | { type: 'user_prompt'; text: string }
  | { type: 'message'; text?: string }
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

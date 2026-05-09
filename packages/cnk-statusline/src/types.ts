export type Phase = 'init' | 'tool' | 'thinking'

export interface SubagentPid {
  subagentId: string
  pid: number
  adapter: string
  startedAt: number
}

export type AgentEvent =
  | { type: 'thought'; text?: string }
  | { type: 'agent_init_started' }
  | { type: 'agent_init_ok' }
  | { type: 'agent_init_failed'; reason?: string }
  | { type: 'tool_call'; name?: string; callId: string }
  | { type: 'tool_result'; callId: string }
  | { type: 'message'; text?: string }
  | { type: 'usage' }
  | { type: 'done'; summary?: string }
  | { type: 'error'; message?: string }
  | { type: 'subagent_started'; agent: string; cwd: string }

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

// src/types/task.ts

export type TaskStatus =
  | 'pending'
  | 'ready'
  | 'running'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type IntentCategory = 'coding' | 'reasoning' | 'reviewing' | 'text' | 'image'
export type PublishMode = 'pr' | 'none'

export interface SelectionConstraints {
  maxInputPricePerM?: number
  maxOutputPricePerM?: number
  minContextWindow?: number
}

export interface TaskSpec {
  name: string          // human-readable, unique within run; used in dependsOn[]
  intent: string        // what the agent should do
  scope?: string[]      // file-path prefixes (convention, not enforced)
  agent?: 'claude-code' | 'gemini' | 'antigravity' | 'opencode' | 'auto'
  model?: string
  /** Token-budget tier; feeds the effort scorer. Defaults to 'medium' when absent. */
  effort?: Effort
  /** Bench category routed to the bench scorer (separate from free-text `intent`). */
  intentCategory?: IntentCategory
  /** Forwarded to selectModel as constraints (price ceilings, context window, etc.). */
  constraints?: SelectionConstraints
  /** Delivery mode for task output: open a PR or return summary/diff only. */
  publishMode?: PublishMode
}

export interface TaskNode {
  taskId: string
  name: string
  spec: TaskSpec
  dependsOn: string[]      // resolved to taskIds at insertion
  status: TaskStatus
  diff?: string
  summary?: string
  failureReason?: string
  createdAt: number
  updatedAt: number
}

export interface ContextPacket {
  runGoal: string
  taskName: string
  taskId: string
  taskIntent: string
  parentThreadId?: string
}

export type RunState = 'idle' | 'running' | 'completed' | 'failed'

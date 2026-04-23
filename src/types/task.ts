// src/types/task.ts

export type TaskStatus =
  | 'pending'
  | 'ready'
  | 'running'
  | 'blocked'
  | 'completed'
  | 'failed'

export interface TaskSpec {
  name: string          // human-readable, unique within run; used in dependsOn[]
  intent: string        // what the agent should do
  scope?: string[]      // file-path prefixes (convention, not enforced)
  agent?: 'claude-code' | 'gemini' | 'antigravity' | 'opencode' | 'auto'
  model?: string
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

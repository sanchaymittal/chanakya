import type { CapabilityPack } from './agent'

export interface TaskSpec {
  id: string
  intent: string
  files: string[]
  dependencies: string[]
  acceptanceCriteria: string[]
  branch: string
  capabilityPack: CapabilityPack
}

export interface ContextPacket {
  graphifySubgraph: object
  mempalaceContext: object[]
  constraints: object
  tokenBudget: number
}

export interface WorkOutput {
  status: 'success' | 'failure' | 'partial'
  diff?: string
  summary: string
  artifacts: string[]
}

export interface ReviewPacket {
  pass: boolean
  issues: string[]
  suggestions: string[]
}

export interface LearningPacket {
  summary: string
  mistakes: string[]
  optimizations: string[]
  patterns: string[]
}

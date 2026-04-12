export type AgentRole =
  | 'planner'
  | 'implementer'
  | 'reviewer'
  | 'tester'
  | 'researcher'
  | 'merger'
  | 'memory-curator'

export interface CapabilityPack {
  tools: string[]
  skills: string[]
  constraints: {
    tokenBudget: number
    costBudget: number
    allowedPaths: string[]
  }
}

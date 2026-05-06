import type { Session } from '../runtime/session'

export interface ToolContext {
  /** Absolute path to the worktree root. All filesystem tools are scoped here. */
  sandboxRoot: string
  /** Live session for appending tool_call / tool_result events */
  session: Session
}

/** Every individual tool implements this signature */
export type ToolFn = (input: unknown, ctx: ToolContext) => Promise<string>

export interface MCPToolDefinition {
  name: string
  description: string
  inputSchema: {
    type: 'object'
    properties: Record<string, { type: string; description: string }>
    required: string[]
  }
}

export { makeReportTokens } from './report-tokens'

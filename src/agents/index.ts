import type { ChildProcess } from 'child_process'

export interface CodingAgent {
  name: string
  available(): Promise<boolean>
  /** Write required config files (GEMINI.md/CLAUDE.md, MCP settings) to sandboxRoot. Must be called before start(). */
  bootstrap(sandboxRoot: string): Promise<void>
  start(sessionId: string, mcpUrl: string, intent: string, workdir?: string): Promise<ChildProcess>
}

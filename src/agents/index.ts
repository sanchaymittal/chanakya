import type { ChildProcess } from 'child_process'

export interface CodingAgent {
  name: string
  available(): Promise<boolean>
  /** Write required config files (GEMINI.md/CLAUDE.md, MCP settings) to sandboxRoot. Must be called before start(). */
  bootstrap(sandboxRoot: string): Promise<void>
  start(sessionId: string, mcpUrl: string, intent: string, workdir?: string): Promise<ChildProcess>
  /**
   * Returns true if the agent is one-shot: it prints output and exits without calling task_complete via MCP.
   * The harness treats a process_exit from a one-shot agent as success.
   * Default: false (undefined = not one-shot).
   */
  isOneShot?(): boolean
}

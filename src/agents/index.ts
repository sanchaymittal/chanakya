import type { ChildProcess } from 'child_process'

export interface CodingAgent {
  name: string
  /** The model identifier used by this agent. Populated from the constructor default or caller override. */
  readonly model: string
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
  /**
   * Probes whether the agent's quota is exhausted. Called by harness when a one-shot agent exits
   * with empty stdout and no tool_call events (silent quota exhaustion detection).
   * Returns true if quota is exhausted; false if the empty exit was a genuine failure.
   * Result should be cached per-process in the implementing class.
   * Default: undefined (no probe).
   */
  probeQuota?(): Promise<boolean>
}

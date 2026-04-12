import type { ChildProcess } from 'child_process'

export interface CodingAgent {
  /** Human-readable name, e.g. 'gemini', 'claude-code' */
  name: string
  /** Returns true if the CLI binary is installed and callable */
  available(): Promise<boolean>
  /**
   * Spawns the agent subprocess connected to the Chanakya MCP server.
   * @param sessionId  Unique identifier for this session (passed in the system prompt)
   * @param mcpUrl     URL of the local MCP server, e.g. http://127.0.0.1:54321
   * @param intent     The task description (passed in the system prompt)
   * @param workdir    Working directory (sandbox root) for the agent process
   */
  start(sessionId: string, mcpUrl: string, intent: string, workdir?: string): Promise<ChildProcess>
}

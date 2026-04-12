import { execSync, spawn } from 'child_process'
import type { ChildProcess } from 'child_process'
import type { CodingAgent } from './index'

export class ClaudeAgent implements CodingAgent {
  name = 'claude-code'

  constructor(private model = 'claude-sonnet-4-6') {}

  async available(): Promise<boolean> {
    try {
      execSync('which claude', { stdio: 'pipe' })
      return true
    } catch {
      return false
    }
  }

  async start(sessionId: string, mcpUrl: string, intent: string): Promise<ChildProcess> {
    const systemPrompt = [
      `You are a coding agent. Session ID: ${sessionId}`,
      'Rules:',
      '- Use MCP tools to read and write files. Do NOT write files directly.',
      '- When your work is complete, you MUST call task_complete with a summary.',
      '- Do not ask for clarification — proceed with reasonable assumptions.',
      `Task: ${intent}`,
    ].join('\n')

    // NOTE: Verify exact flag with `claude --help` before running integration tests.
    // Common variants: --mcp-url <url>, --mcp <url>
    return spawn('claude', ['--mcp-url', mcpUrl, '-p', systemPrompt], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    })
  }
}

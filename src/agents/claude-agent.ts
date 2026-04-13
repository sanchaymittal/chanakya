import { execSync, spawn } from 'child_process'
import type { ChildProcess } from 'child_process'
import type { CodingAgent } from './index'
import { AGENT_STDIO_CONFIG } from './constants'

export class ClaudeAgent implements CodingAgent {
  name = 'claude-code'

  constructor(private model: string = 'claude-sonnet-4-6') {}

  async available(): Promise<boolean> {
    try {
      execSync('which claude', { stdio: 'pipe' })
      return true
    } catch (error) {
      console.error('Claude agent not available:', error)
      return false
    }
  }

  async start(sessionId: string, mcpUrl: string, intent: string, workdir?: string): Promise<ChildProcess> {
    const prompt = [
      `You are a coding agent. Session ID: ${sessionId}`,
      'Rules:',
      '- Use MCP tools to read and write files. Do NOT write files directly.',
      '- When your work is complete, you MUST call task_complete with a summary.',
      '- Do not ask for clarification — proceed with reasonable assumptions.',
      `Task: ${intent}`,
    ].join('\n')

    // --mcp-config accepts an inline JSON string configuring MCP servers.
    // mcp-remote bridges the StreamableHTTP MCP server to the stdio transport claude expects.
    const mcpConfig = JSON.stringify({
      mcpServers: {
        chanakya: {
          command: 'npx',
          args: ['-y', 'mcp-remote', `${mcpUrl}/mcp`, '--allow-http', '--transport', 'http-only'],
        },
      },
    })

    return spawn('claude', [
      '--model', this.model,
      '--mcp-config', mcpConfig,
      '--dangerously-skip-permissions',
      '-p', prompt,
    ], {
      cwd: workdir,
      stdio: AGENT_STDIO_CONFIG,
      env: { ...process.env },
    })
  }
}

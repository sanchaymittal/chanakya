import { execSync, spawn } from 'child_process'
import type { ChildProcess } from 'child_process'
import type { CodingAgent } from './index'
import { AGENT_STDIO_CONFIG } from './constants'

export class AntigravityCliAgent implements CodingAgent {
  name = 'antigravity'

  constructor(private model: string = 'antigravity-claude-sonnet-4-6') {}

  async available(): Promise<boolean> {
    try {
      // Use `ag --version` to distinguish antigravity-cli from the_silver_searcher, which also
      // installs as `ag`. The antigravity-cli --version output contains "antigravity";
      // the_silver_searcher --version output is "ag version X.Y.Z" with no mention of "antigravity".
      const output = execSync('ag --version 2>&1', { stdio: 'pipe' }).toString()
      return output.includes('antigravity')
    } catch (error) {
      console.error('antigravity agent not available:', error)
      return false
    }
  }

  isOneShot(): boolean {
    return true
  }

  async bootstrap(_sandboxRoot: string): Promise<void> {
    // The ag CLI is a one-shot chat tool with no MCP support.
    // No settings file or bootstrap instructions are needed.
  }

  async start(sessionId: string, _mcpUrl: string, intent: string, workdir?: string): Promise<ChildProcess> {
    const systemPrompt = [
      `You are a coding agent. Session ID: ${sessionId}`,
      'Rules:',
      '- When your work is complete, summarize what you did.',
      '- Do not ask for clarification — proceed with reasonable assumptions.',
    ].join('\n')

    const prompt = `Task: ${intent}`

    return spawn('ag', ['chat', '-m', this.model, '-s', systemPrompt, prompt], {
      cwd: workdir,
      stdio: AGENT_STDIO_CONFIG,
      env: { ...process.env },
    })
  }
}

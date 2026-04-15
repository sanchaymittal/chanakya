import { execSync, spawn } from 'child_process'
import type { ChildProcess } from 'child_process'
import type { CodingAgent } from './index'
import { AGENT_STDIO_CONFIG } from './constants'

export class AntigravityCliAgent implements CodingAgent {
  name = 'antigravity'

  constructor(private model: string = 'antigravity-claude-sonnet-4-6') {}

  async available(): Promise<boolean> {
    try {
      execSync('which ag', { stdio: 'pipe' })
      return true
    } catch {
      return false
    }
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

import { execSync, spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { ChildProcess } from 'child_process'
import type { CodingAgent } from './index'
import { AGENT_STDIO_CONFIG } from './constants'
import { AGENT_BOOTSTRAP_RULES } from './bootstrap-content'

export class ClaudeAgent implements CodingAgent {
  name = 'claude-code'
  private _mempalaceConfig: unknown = null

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

  async bootstrap(sandboxRoot: string): Promise<void> {
    const globalPath = path.join(os.homedir(), '.gemini', 'settings.json')
    let globalSettings: Record<string, unknown> = {}
    try {
      globalSettings = JSON.parse(fs.readFileSync(globalPath, 'utf8')) as Record<string, unknown>
    } catch { /* no global settings */ }

    const globalMcpServers = (globalSettings.mcpServers as Record<string, unknown>) ?? {}
    if (!globalMcpServers['mempalace']) {
      throw new Error('mempalace MCP not configured in ~/.gemini/settings.json — cannot bootstrap agent')
    }

    this._mempalaceConfig = globalMcpServers['mempalace']
    fs.writeFileSync(path.join(sandboxRoot, 'CLAUDE.md'), AGENT_BOOTSTRAP_RULES)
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

    const mcpServers: Record<string, unknown> = {
      chanakya: {
        command: 'npx',
        args: ['-y', 'mcp-remote', `${mcpUrl}/mcp`, '--allow-http', '--transport', 'http-only'],
      },
    }
    if (this._mempalaceConfig) {
      mcpServers['mempalace'] = this._mempalaceConfig
    }

    const mcpConfig = JSON.stringify({ mcpServers })

    return spawn('claude', [
      '--model', this.model,
      '--output-format', 'stream-json',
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

import { execSync, spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { ChildProcess } from 'child_process'
import type { CodingAgent } from './index'
import { AGENT_STDIO_CONFIG } from './constants'
import { AGENT_BOOTSTRAP_RULES } from './bootstrap-content'

export class OpencodeAgent implements CodingAgent {
  name = 'opencode'

  constructor(private model: string = 'opencode-default-model') {} // TODO: determine default model for opencode

  async available(): Promise<boolean> {
    try {
      // TODO: Determine how to check for opencode availability.
      // For now, assume it's always available or check for a specific binary/env var.
      execSync('which opencode', { stdio: 'pipe' })
      return true
    } catch (error) {
      console.error('Opencode agent not available:', error)
      return false
    }
  }

  async bootstrap(sandboxRoot: string): Promise<void> {
    // Read global settings to find mempalace config
    const globalPath = path.join(os.homedir(), '.gemini', 'settings.json')
    let globalSettings: Record<string, unknown> = {}
    try {
      globalSettings = JSON.parse(fs.readFileSync(globalPath, 'utf8')) as Record<string, unknown>
    } catch { /* no global settings — mempalace check will fail below */ }

    const globalMcpServers = (globalSettings.mcpServers as Record<string, unknown>) ?? {}
    if (!globalMcpServers['mempalace']) {
      throw new Error('mempalace MCP not configured in ~/.gemini/settings.json — cannot bootstrap agent')
    }

    // Write GEMINI.md to sandbox root
    fs.writeFileSync(path.join(sandboxRoot, 'GEMINI.md'), AGENT_BOOTSTRAP_RULES)
    // Note: .gemini/settings.json (with chanakya + mempalace merged) is written in start()
    // because start() already merges global settings including the mempalace entry.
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

    // Write per-workdir .gemini/settings.json so gemini-cli picks up our MCP server.
    // Merges with global ~/.gemini/settings.json to preserve auth and other servers.
    if (workdir) {
      const geminiDir = path.join(workdir, '.gemini')
      fs.mkdirSync(geminiDir, { recursive: true })

      const globalPath = path.join(os.homedir(), '.gemini', 'settings.json')
      let global: Record<string, unknown> = {}
      try { global = JSON.parse(fs.readFileSync(globalPath, 'utf8')) } catch { /* no global settings */ }

      const settings = {
        ...global,
        mcpServers: {
          ...((global.mcpServers as Record<string, unknown>) ?? {}),
          chanakya: {
            // httpUrl = Gemini's native Streamable HTTP transport (no mcp-remote needed)
            httpUrl: `${mcpUrl}/mcp`,
            trust: true,
          },
        },
      }
      fs.writeFileSync(path.join(geminiDir, 'settings.json'), JSON.stringify(settings, null, 2))
    }

    // TODO: Determine the actual command to run for opencode.
    // Assuming 'opencode' is the CLI command similar to 'gemini' or 'claude'.
    return spawn('opencode', ['-m', this.model, '-p', prompt, '--yolo'], { // --yolo skips user confirmation for tool calls and dangerous commands.
      cwd: workdir,
      stdio: AGENT_STDIO_CONFIG,
      env: { ...process.env },
    })
  }
}

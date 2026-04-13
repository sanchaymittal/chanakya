import { execSync, spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { ChildProcess } from 'child_process'
import type { CodingAgent } from './index'
import { AGENT_STDIO_CONFIG } from './constants'

export class GeminiAgent implements CodingAgent {
  name = 'gemini'

  constructor(private model: string = 'gemini-2.5-flash') {}

  async available(): Promise<boolean> {
    try {
      execSync('which gemini', { stdio: 'pipe' })
      return true
    } catch (error) {
      console.error('Gemini agent not available:', error)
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

    return spawn('gemini', ['-m', this.model, '-p', prompt, '--yolo'], { // --yolo skips user confirmation for tool calls and dangerous commands.
      cwd: workdir,
      stdio: AGENT_STDIO_CONFIG,
      env: { ...process.env },
    })
  }
}

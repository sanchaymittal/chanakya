import { execSync, exec, spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { ChildProcess } from 'child_process'
import type { CodingAgent } from './index'
import { AGENT_STDIO_CONFIG } from './constants'
import { AGENT_BOOTSTRAP_RULES } from './bootstrap-content'
import { DEFAULT_GEMINI_MODEL } from './defaults'

/** Module-level cache: maps agent name to probe Promise so the shell-out runs at most once per process. */
const _quotaProbeCache = new Map<string, Promise<boolean>>()

export class GeminiAgent implements CodingAgent {
  name = 'gemini'

  constructor(public readonly model: string = DEFAULT_GEMINI_MODEL) {}

  async available(): Promise<boolean> {
    try {
      execSync('which gemini', { stdio: 'pipe' })
      return true
    } catch (error) {
      console.error('Gemini agent not available:', error)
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

  /**
   * Probes whether the Gemini quota is exhausted by running `gemini -p "hi"` and checking
   * stdout+stderr for a case-insensitive "quota" match. Result is cached module-level so
   * the shell-out fires at most once per process.
   */
  probeQuota(): Promise<boolean> {
    const cached = _quotaProbeCache.get(this.name)
    if (cached) return cached
    const probe = new Promise<boolean>((resolve) => {
      exec('gemini -p "hi" 2>&1', { timeout: 10_000 }, (_err, stdout, stderr) => {
        resolve(/quota/i.test(stdout + stderr))
      })
    })
    _quotaProbeCache.set(this.name, probe)
    return probe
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

    // Write per-workdir .gemini/settings.json so gemini-cli picks up our MCP server. // CI-allow-literal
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

    return spawn('gemini', ['-m', this.model, '--output-format', 'stream-json', '-p', prompt, '--yolo'], { // --yolo skips user confirmation for tool calls and dangerous commands.
      cwd: workdir,
      stdio: AGENT_STDIO_CONFIG,
      env: { ...process.env },
    })
  }
}

import { execSync, spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import type { ChildProcess } from 'child_process'
import type { CodingAgent } from './index'
import { AGENT_STDIO_CONFIG } from './constants'
import { AGENT_BOOTSTRAP_RULES } from './bootstrap-content'
import { DEFAULT_OPENCODE_MODEL } from './defaults'

export class OpencodeAgent implements CodingAgent {
  name = 'opencode'

  constructor(public readonly model: string = DEFAULT_OPENCODE_MODEL) {}

  async available(): Promise<boolean> {
    try {
      execSync('which opencode', { stdio: 'pipe' })
      return true
    } catch {
      return false
    }
  }

  async bootstrap(sandboxRoot: string): Promise<void> {
    // Write AGENTS.md so opencode picks up chanakya harness rules via instructions config.
    // opencode supports a project-local `opencode.json` with an `instructions` array
    // that lists additional instruction files. We write AGENTS.md and point to it from
    // opencode.json. Bootstrap does not know the mcpUrl yet — start() writes the final
    // opencode.json that includes both MCP server config and the instruction reference.
    fs.writeFileSync(path.join(sandboxRoot, 'AGENTS.md'), AGENT_BOOTSTRAP_RULES)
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

    // Write per-workdir opencode.json so opencode picks up our MCP server and rules.
    // opencode supports project-local config at <workdir>/opencode.json.
    // MCP server type "remote" connects to an HTTP Streamable MCP endpoint.
    if (workdir) {
      const config = {
        $schema: 'https://opencode.ai/config.json',
        instructions: ['AGENTS.md'],
        mcp: {
          chanakya: {
            type: 'remote',
            url: `${mcpUrl}/mcp`,
            enabled: true,
          },
        },
      }
      fs.writeFileSync(path.join(workdir, 'opencode.json'), JSON.stringify(config, null, 2))
    }

    // opencode run --model <model> --dir <workdir> --format json --dangerously-skip-permissions <prompt>
    // --format json emits structured JSON events on stdout (mirrors Gemini's JSON mode).
    // isOneShot() returns true because we cannot verify that opencode reliably calls
    // task_complete via MCP — treating process exit as success is the safer default.
    const args = [
      'run',
      '--model', this.model,
      '--format', 'json',
      '--dangerously-skip-permissions',
      prompt,
    ]
    if (workdir) {
      args.splice(1, 0, '--dir', workdir)
    }

    return spawn('opencode', args, {
      cwd: workdir,
      stdio: AGENT_STDIO_CONFIG,
      env: { ...process.env },
    })
  }

  isOneShot(): boolean {
    // opencode run exits after completing the task; we cannot verify it reliably
    // calls task_complete via MCP, so treat process exit as success (one-shot).
    return true
  }
}

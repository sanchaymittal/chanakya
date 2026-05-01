import { execSync, spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import type { ChildProcess } from 'child_process'
import type { CodingAgent } from './index'
import { AGENT_STDIO_CONFIG } from './constants'
import { WORKER_BOOTSTRAP_RULES } from './bootstrap-content'
import { DEFAULT_CLAUDE_MODEL } from './defaults'

export class ClaudeAgent implements CodingAgent {
  name = 'claude-code' // CI-allow-literal

  constructor(public readonly model: string = DEFAULT_CLAUDE_MODEL) {}

  async available(): Promise<boolean> {
    try {
      execSync('claude --version', { stdio: 'pipe' })
      return true
    } catch {
      return false
    }
  }

  async bootstrap(sandboxRoot: string): Promise<void> {
    // Write CLAUDE.md to sandbox root so claude-code picks up chanakya harness rules. // CI-allow-literal
    // Claude manages mempalace via its own plugin system (~/.claude/settings.json) -
    // no MCP injection needed here.
    fs.writeFileSync(path.join(sandboxRoot, 'CLAUDE.md'), WORKER_BOOTSTRAP_RULES)
  }

  async start(sessionId: string, _mcpUrl: string, intent: string, workdir?: string): Promise<ChildProcess> {
    const prompt = [
      // M.1 — Explicit reminder at top of prompt: agent often skips task_complete. // CI-allow-literal
      'IMPORTANT: You MUST call task_complete(<PR URL or summary>) at the very end of your work. Do not exit without calling it.',
      `You are a coding agent. Session ID: ${sessionId}`,
      'Rules:',
      '- Use MCP tools to read and write files. Do NOT write files directly.',
      '- When your work is complete, you MUST call task_complete with a summary.',
      '- Do not ask for clarification -- proceed with reasonable assumptions.',
      `Task: ${intent}`,
    ].join('\n')

    // Parse runId and taskId from sessionId (format: "runId:taskId")
    const [runId, taskId] = sessionId.split(':')

    // Resolve absolute paths so the subprocess can locate the events dir and DB
    // regardless of its cwd (which will be sandbox.root, not the repo root).
    const eventsDir = path.resolve('.chanakya/events')
    const dbPath = process.env.CHANAKYA_DB_PATH ?? path.resolve('.chanakya/db/chanakya.db')

    // Resolve the dist path for the stdio subagent server.
    // __dirname is dist/agents/ at runtime, so we navigate to dist/runtime/.
    const serverScript = path.resolve(__dirname, '../runtime/subagent-mcp-stdio.js')

    const mcpConfig = JSON.stringify({
      mcpServers: {
        chanakya: {
          command: 'node',
          args: [serverScript],
          env: {
            CHANAKYA_RUN_ID: runId,
            CHANAKYA_TASK_ID: taskId,
            CHANAKYA_SANDBOX_ROOT: workdir ?? process.cwd(),
            CHANAKYA_EVENTS_DIR: eventsDir,
            CHANAKYA_DB_PATH: dbPath,
            // Pass the repo root so subagent-mcp-stdio can validate CHANAKYA_SANDBOX_ROOT
            // against the correct worktrees base path. Without this, the MCP server inherits
            // cwd = sandboxRoot and computes worktreesBase relative to itself — causing the
            // path-traversal guard to die() before any tools are served.
            CHANAKYA_REPO_ROOT: process.cwd(),
          },
        },
      },
    })

    // --verbose is required when using --output-format stream-json with --print (-p).
    // Without it, claude CLI 2.1+ exits immediately with an error.
    return spawn('claude', [
      '--model', this.model,
      '--output-format', 'stream-json',
      '--verbose',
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

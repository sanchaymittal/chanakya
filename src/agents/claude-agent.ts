import { execSync, spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import type { ChildProcess } from 'child_process'
import type { CodingAgent } from './index'
import { AGENT_STDIO_CONFIG } from './constants'
import { AGENT_BOOTSTRAP_RULES } from './bootstrap-content'

export class ClaudeAgent implements CodingAgent {
  name = 'claude-code' // CI-allow-literal

  constructor(private model: string = 'claude-sonnet-4-6') {} // CI-allow-literal

  async available(): Promise<boolean> {
    // Temporarily returns false: the claude-code sub-agent path is broken in Claude CLI 2.1.x. // CI-allow-literal
    // Claude silently marks chanakya's StreamableHTTPServerTransport MCP server as status:"failed",
    // no tool calls fire, and the run exits within ~9s with only an agent_started event.
    // Reproduced via isolated probe: native http config + --strict-mcp-config + curl-verified MCP server
    // resulted in zero MCP requests from Claude. See docs/cli.md for full diagnosis.
    // Returning false here keeps the `auto` agent selector from picking claude-code until the
    // upstream CLI ships a fix (or chanakya's MCP server adds an SSE fallback path).
    return false
  }

  async bootstrap(sandboxRoot: string): Promise<void> {
    // Write CLAUDE.md to sandbox root so claude-code picks up chanakya harness rules. // CI-allow-literal
    // Claude manages mempalace via its own plugin system (~/.claude/settings.json) —
    // no MCP injection needed here.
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

    const mcpConfig = JSON.stringify({
      mcpServers: {
        chanakya: {
          command: 'npx',
          args: ['-y', 'mcp-remote', `${mcpUrl}/mcp`, '--allow-http', '--transport', 'http-only'],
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

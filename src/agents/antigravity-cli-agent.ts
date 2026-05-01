import { execSync, spawn } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import type { ChildProcess } from 'child_process'
import type { CodingAgent } from './index'
import { AGENT_STDIO_CONFIG } from './constants'
import { DEFAULT_ANTIGRAVITY_MODEL } from './defaults'

// AGENTS.md is written into the sandbox for reference. The ag CLI's `run`
// subcommand has its own built-in system prompt (see ag's src/agent.js
// makeSystemPrompt) which already enforces these rules; this file is kept
// as a harness-side artifact so humans inspecting the sandbox can see the
// contract the sub-agent was spawned under.
const AGENT_BOOTSTRAP_RULES = [
  '# Agent Rules',
  '',
  '1. Use tools to complete the task — read files, write files, run commands as needed.',
  '2. When your work is complete, call task_complete with a summary of what you did.',
  '3. Do not ask for clarification — proceed with reasonable assumptions.',
  '4. Do not hallucinate tool results — wait for real observations before continuing.',
  '5. Do NOT call task_complete as your first action. Always use at least one tool (read_file, write_file, or run_bash) to complete the actual work before calling task_complete.',
].join('\n')

export class AntigravityCliAgent implements CodingAgent {
  name = 'antigravity'

  constructor(public readonly model: string = DEFAULT_ANTIGRAVITY_MODEL) {}

  async available(): Promise<boolean> {
    // Probe `ag run --help` and verify the output is from antigravity-cli. // CI-allow-literal
    // Checking exit code alone is insufficient because the silver-searcher (`ag`)
    // also installs as `ag` on many systems. We verify the output identifies
    // antigravity-cli's `run` subcommand. // CI-allow-literal
    try {
      const output = execSync('ag run --help 2>&1', { stdio: 'pipe' }).toString()
      return (
        output.includes('antigravity') ||
        output.includes('Antigravity') ||
        output.includes('agentic task')
      )
    } catch {
      return false
    }
  }

  isOneShot(): boolean {
    // `ag run` wires MCP and the sub-agent calls task_complete via the harness's
    // MCP server. When task_complete fires, session.isComplete() is true and
    // Harness._waitForSignal returns before the process exits. The one-shot
    // exit path in Harness (line ~131) is only reached as a fallback when the
    // sub-agent exits without calling task_complete — in that case we want the
    // "captured stdout = success" behavior rather than a hard failure.
    return true
  }

  async bootstrap(sandboxRoot: string): Promise<void> {
    fs.writeFileSync(path.join(sandboxRoot, 'AGENTS.md'), AGENT_BOOTSTRAP_RULES)
  }

  async start(sessionId: string, mcpUrl: string, intent: string, workdir?: string): Promise<ChildProcess> {
    // Use `ag run` (agentic subcommand with MCP + tools) rather than `ag chat`
    // (one-shot raw inference, no tools). `ag chat` invokes callRawInference
    // with tools=null (see ag src/cli.js ~line 120), so it cannot call MCP
    // tools — meaning the sub-agent never calls task_complete and the harness
    // times out or only reports textual output with no side effects.
    //
    // `ag run` reads .ag/mcp.json from its working directory and connects to
    // the listed MCP servers via HTTP transport, exposing those tools to the
    // model alongside the builtins (read_file, write_file, run_bash, etc.).
    if (workdir) {
      const agDir = path.join(workdir, '.ag')
      fs.mkdirSync(agDir, { recursive: true })
      fs.writeFileSync(
        path.join(agDir, 'mcp.json'),
        JSON.stringify(
          {
            mcpServers: {
              chanakya: {
                transport: 'http',
                url: `${mcpUrl}/mcp`,
              },
            },
          },
          null,
          2,
        ),
      )
    }

    // Fold session id into the intent since `ag run` does not accept a -s flag.
    // The directive is appended at the END (after intent) to exploit recency
    // bias in Sonnet-thinking mode on long briefs — mid-prompt instructions are
    // frequently dropped when the brief exceeds ~4k chars.
    const toolUseDirective = [
      '---',
      'CRITICAL: Before exiting, you MUST call the `task_complete` MCP tool with a summary of what you did.',
      'If you cannot proceed, call `task_failed` with the reason.',
      'Do not respond with inline text and exit — the harness only sees tool calls, not your output.',
    ].join('\n')
    const prompt = `Session: ${sessionId}\n\n${intent}\n\n${toolUseDirective}`

    return spawn('ag', ['run', '-m', this.model, prompt], {
      cwd: workdir,
      stdio: AGENT_STDIO_CONFIG,
      // L1: AG_DEBUG surfaces MCP client silent connection/init errors to stderr.
      // Without it, ag's MCP client swallows errors (see ag src/mcp/client.js:184)
      // making it impossible to distinguish "MCP not connected" from "task ran but
      // exited without task_complete".
      env: { ...process.env, AG_DEBUG: '1' },
    })
  }
}

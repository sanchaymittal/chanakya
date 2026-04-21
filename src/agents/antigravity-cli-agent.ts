import { execSync, spawn } from 'child_process'
import type { ChildProcess } from 'child_process'
import type { CodingAgent } from './index'
import { AGENT_STDIO_CONFIG } from './constants'

// System prompt injected into every ag chat invocation so the model knows the
// session context and when to stop. ag chat is a one-shot subcommand: it sends
// a single message and exits. Per `ag --help`, the agentic subcommand is
// `ag run`, but project memory (feedback_antigravity_complex_tasks.md) confirmed
// that `ag run` calls task_complete("") silently on complex tasks, making it
// indistinguishable from an empty run. `ag chat` is the verified-working path.
function buildSystemPrompt(sessionId: string): string {
  return [
    `Session: ${sessionId}`,
    '',
    '# Agent Rules',
    '1. Use tools to complete the task — read files, write files, run commands as needed.',
    '2. When your work is complete, provide a detailed summary of what you did.',
    '3. Do not ask for clarification — proceed with reasonable assumptions.',
    '4. Do not hallucinate tool results — wait for real observations before continuing.',
  ].join('\n')
}

export class AntigravityCliAgent implements CodingAgent {
  name = 'antigravity'

  constructor(private model: string = 'antigravity-claude-sonnet-4-6') {} // CI-allow-literal

  async available(): Promise<boolean> {
    // Probe `ag chat --help` and verify the output contains the expected
    // "antigravity" or "chat" keyword. Checking exit code alone is insufficient
    // because the silver-searcher (`ag`) also installs as `ag` on many systems
    // but has no `chat` subcommand. We verify the output is from antigravity-cli.
    try {
      const output = execSync('ag chat --help 2>&1', { stdio: 'pipe' }).toString()
      return output.includes('antigravity') || output.includes('Antigravity') || output.includes('chat')
    } catch {
      return false
    }
  }

  isOneShot(): boolean {
    return true
  }

  async bootstrap(_sandboxRoot: string): Promise<void> {
    // ag chat does not read AGENTS.md or any sandbox config — it is driven
    // entirely by the system prompt passed via -s. Bootstrap is a no-op here.
  }

  async start(sessionId: string, _mcpUrl: string, intent: string, workdir?: string): Promise<ChildProcess> {
    // Use `ag chat` (one-shot message) rather than `ag run` (agentic task runner).
    // Rationale: per `ag --help`, `ag run` is the agentic subcommand that reads/
    // writes files and uses MCP tools, but field experience (feedback_antigravity_
    // complex_tasks.md) shows it silently calls task_complete("") on complex tasks,
    // returning empty stdout. `ag chat` with the system prompt containing our rules
    // is the verified-working path that produces non-empty output we can validate.
    //
    // Note: ag chat has no MCP support — mcpUrl is intentionally ignored.
    const systemPrompt = buildSystemPrompt(sessionId)

    return spawn('ag', ['chat', '-m', this.model, '-s', systemPrompt, intent], {
      cwd: workdir,
      stdio: AGENT_STDIO_CONFIG,
      env: { ...process.env },
    })
  }
}

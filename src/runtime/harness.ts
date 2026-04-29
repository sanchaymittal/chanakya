import fs from 'fs'
import path from 'path'
import type { CodingAgent } from '../agents/index'
import type { ToolSet } from './tool-set'
import type { Session } from './session'
import type { Sandbox } from './sandbox'
import type { WorkOutput } from '../types/artifacts'
import type { ContextPacket } from '../types/task'
import { ChanakayMCPServer } from './mcp-server'
import { parseGeminiTokens, parseClaudeTokens, parseOpencodeTokens } from './token-parser'
import { insertTokenUsage } from '../memory/sqlite'

const POLL_MS = 500

/**
 * Rolling in-memory buffer that retains only the most recent `maxBytes` of data.
 * Used to bound stdout/stderr memory regardless of sub-agent verbosity.
 * Older chunks are dropped once the retained size would exceed the cap.
 */
export class RollingBuffer {
  private chunks: Buffer[] = []
  private totalBytes = 0
  readonly maxBytes: number

  constructor(maxBytes: number = 1024 * 1024 /* 1 MB */) {
    this.maxBytes = maxBytes
  }

  push(chunk: Buffer): void {
    this.chunks.push(chunk)
    this.totalBytes += chunk.length
    // Drop oldest chunks until we are within the cap.
    while (this.totalBytes > this.maxBytes && this.chunks.length > 0) {
      const dropped = this.chunks.shift()!
      this.totalBytes -= dropped.length
    }
  }

  concat(): Buffer {
    return Buffer.concat(this.chunks)
  }

  get length(): number {
    return this.totalBytes
  }
}

function truncateWithEllipsis(str: string, maxLength: number): string {
  if (str.length > maxLength) {
    return str.slice(0, maxLength - 15) + '...[truncated]' // -15 to account for "...[truncated]"
  }
  return str
}

export class Harness {
  async run(
    agent: CodingAgent,
    toolset: ToolSet,
    session: Session,
    sandbox: Sandbox,
    contextPacket: ContextPacket,
    timeoutMs: number = 300_000
  ): Promise<WorkOutput> {
    const intent = [
      `Run goal: ${contextPacket.runGoal}`,
      `Your task [${contextPacket.taskName}]: ${contextPacket.taskIntent}`,
      `Call task_complete() when your work is done, or task_failed() if you cannot proceed.`,
    ].join('\n')

    // Bootstrap agent — validates requirements and writes config files
    try {
      await agent.bootstrap(sandbox.root)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return { status: 'failure', summary: `Agent bootstrap failed: ${msg}`, artifacts: [] }
    }

    const mcpServer = new ChanakayMCPServer(toolset, session)
    const { url } = await mcpServer.start()

    session.append('agent_started', { agent: agent.name, mcpUrl: url, ts: new Date().toISOString() })

    let proc: import('child_process').ChildProcess
    try {
      proc = await agent.start(session.sessionId, url, intent, sandbox.root)
    } catch (err) {
      await mcpServer.stop().catch(() => {})
      throw err
    }

    // Always create the stderr.log file so tooling can rely on its presence,
    // even when the agent writes nothing to stderr.
    const runDir = path.resolve('.chanakya/runs', session.runId)
    fs.mkdirSync(runDir, { recursive: true })
    const stderrStream = fs.createWriteStream(path.join(runDir, 'stderr.log'), { flags: 'a' })

    const errBuffer = new RollingBuffer()
    proc.stderr?.on('data', (chunk: Buffer) => {
      errBuffer.push(chunk)
      stderrStream.write(chunk)
    })

    const outBuffer = new RollingBuffer()
    proc.stdout?.on('data', (chunk: Buffer) => {
      outBuffer.push(chunk)
    })

    const { reason, exit_code, signal } = await this._waitForSignal(session, proc, timeoutMs)

    // Flush and close the stderr log stream.
    await new Promise<void>((resolve) => {
      stderrStream.end(resolve)
    })

    // Capture and store token usage (best-effort — never throws)
    // Gemini: reads ~/.gemini/tmp/<runId>/chats/*.json and sums msg.tokens (async file read).
    // Claude: parses --output-format stream-json result event from stdout.
    // Opencode: gap — --format json event stream does not expose token counts (see parseOpencodeTokens).
    // Antigravity: intentional — ag does not expose tokens via any CLI surface.
    try {
      const stdout = outBuffer.concat().toString('utf8')
      let tokens: { input_tokens: number; output_tokens: number; cached_tokens: number }
      if (agent.name === 'gemini') {
        tokens = await parseGeminiTokens(session.runId)
      } else if (agent.name === 'antigravity') {
        // intentional: ag does not expose tokens
        tokens = { input_tokens: 0, output_tokens: 0, cached_tokens: 0 }
      } else if (agent.name === 'opencode') {
        tokens = parseOpencodeTokens(stdout)
      } else {
        tokens = parseClaudeTokens(stdout)
      }
      insertTokenUsage(session.runId, session.taskId, `subagent:${agent.name}`, tokens)
    } catch (err) {
      console.error('Warning: failed to record token usage:', err)
    }

    await mcpServer.stop().catch(() => { /* best-effort */ })

    // Clean up mcp.json written by antigravity-cli-agent so ag does not try to reconnect on next standalone run
    try {
      const mcpJsonPath = path.join(sandbox.root, '.ag', 'mcp.json')
      if (fs.existsSync(mcpJsonPath)) fs.unlinkSync(mcpJsonPath)
    } catch { /* best-effort */ }

    try { proc.kill('SIGTERM') } catch { /* already gone */ }

    if (reason === 'timeout' && !session.isComplete()) {
      if (agent.isOneShot?.()) {
        // For one-shot agents that hang past the timeout, check whether any real
        // work was observed. If no tool_call events fired, nothing was done.
        const hasToolActivity = session.events().some(e => e.type === 'tool_call')
        if (!hasToolActivity) {
          session.append('run_complete', { status: 'failure', exit_code, signal, ts: new Date().toISOString() })
          return {
            status: 'failure',
            summary: `Agent timed out with no tool activity — no work was done`,
            artifacts: [],
          }
        }
      }
      const stderr = truncateWithEllipsis(errBuffer.concat().toString('utf8'), 500)
      return {
        status: 'failure',
        summary: `Agent timed out after ${Math.round(timeoutMs / 1000)}s without calling task_complete. stderr: ${stderr}`,
        artifacts: [],
      }
    }

    if (reason === 'process_exit' && !session.isComplete()) {
      if (agent.isOneShot?.()) {
        // One-shot agents (e.g. antigravity) print their response and exit — they never call
        // task_complete via MCP. Require at least one signal of real activity before marking
        // success: non-empty stdout OR at least one tool_call event recorded in the session.
        // If neither is present the agent exited immediately without doing any work (false
        // success) and we mark the run as failure — empty stdout + no tool activity means no work was done.
        const stdout = outBuffer.concat().toString('utf8').trim()
        const hasToolActivity = session.events().some(e => e.type === 'tool_call')
        if (stdout.length === 0 && !hasToolActivity) {
          // When exit is silent (empty stdout + no tool activity), probe for quota exhaustion
          // so we can distinguish quota_exhausted from generic failure.
          let runCompleteStatus: string = 'failure'
          let summary = 'one-shot agent exited without output or tool activity — no evidence of work'
          if (agent.probeQuota) {
            const quotaExhausted = await agent.probeQuota()
            if (quotaExhausted) {
              runCompleteStatus = 'quota_exhausted'
              summary = 'gemini quota exhausted — empty stdout + no tool activity'
            }
          }
          session.append('run_complete', { status: runCompleteStatus, exit_code, signal, ts: new Date().toISOString() })
          return {
            status: 'failure',
            summary,
            artifacts: [],
          }
        }
        session.markComplete?.(stdout)
        session.append('run_complete', { status: 'success', exit_code, signal, ts: new Date().toISOString() })
        return {
          status: 'success',
          summary: stdout,
          artifacts: [],
        }
      }
      const stderr = truncateWithEllipsis(errBuffer.concat().toString('utf8'), 500)
      return {
        status: 'failure',
        summary: `Agent exited without calling task_complete. stderr: ${stderr}`,
        artifacts: [],
      }
    }

    if (session.isFailed()) {
      return {
        status: 'failure',
        summary: session.failureReason,
        artifacts: [],
      }
    }

    const diff = await sandbox.diffSinceBase().catch(() => '')
    session.append('run_complete', { status: 'success', exit_code, signal, ts: new Date().toISOString() })

    return {
      status: 'success',
      diff,
      summary: session.completionSummary,
      artifacts: [],
    }
  }

  _waitForSignal(
    session: Session,
    proc: import('child_process').ChildProcess,
    timeoutMs: number
  ): Promise<{ reason: 'complete' | 'process_exit' | 'timeout'; exit_code: number | null; signal: NodeJS.Signals | null }> {
    return new Promise((resolve) => {
      let done = false
      let capturedExitCode: number | null = null
      let capturedSignal: NodeJS.Signals | null = null

      const finish = (reason: 'complete' | 'process_exit' | 'timeout') => {
        if (done) return
        done = true
        clearInterval(pollInterval)
        clearTimeout(timeoutHandle)
        resolve({ reason, exit_code: capturedExitCode, signal: capturedSignal })
      }

      const pollInterval = setInterval(() => {
        if (session.isComplete()) finish('complete')
      }, POLL_MS)

      proc.on('exit', (code: number | null, sig: NodeJS.Signals | null) => {
        capturedExitCode = code
        capturedSignal = sig
        finish('process_exit')
      })
      proc.on('error', () => finish('process_exit'))

      const timeoutHandle = setTimeout(() => finish('timeout'), timeoutMs)
    })
  }
}

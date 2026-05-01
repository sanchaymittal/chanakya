import fs from 'fs'
import path from 'path'
import { execFileSync } from 'node:child_process'
import type { CodingAgent } from '../agents/index'
import type { ToolSet } from './tool-set'
import type { Session } from './session'
import type { Sandbox } from './sandbox'
import type { WorkOutput } from '../types/artifacts'
import type { ContextPacket } from '../types/task'
import { ChanakayMCPServer } from './mcp-server'
import { parseGeminiTokens, parseClaudeTokens, parseOpencodeTokens, extractGeminiTokensFromResult } from './token-parser'
import { insertTokenUsage } from '../memory/sqlite'
import { RollingBuffer } from './rolling-buffer'
import { GeminiStreamJsonParser, translate } from './gemini-stream-json-parser'

// Re-export for back-compat — callers that imported RollingBuffer from harness still work.
export { RollingBuffer } from './rolling-buffer'

const POLL_MS = 500

/** Default wall-clock timeout (ms) — overridable via CHANAKYA_AGENT_TIMEOUT_MS. */
export const DEFAULT_AGENT_TIMEOUT_MS = 600_000
/** Default idle watchdog threshold (ms) — overridable via CHANAKYA_AGENT_IDLE_TIMEOUT_MS. */
export const DEFAULT_AGENT_IDLE_TIMEOUT_MS = 120_000

/**
 * One-shot agents (antigravity, opencode) use stdout as their success summary.
 * Use a 16 MB cap so verbose AG runs don't silently lose the leading context
 * that operators need to diagnose failures. The 1 MB default (RollingBuffer) is
 * kept for streaming agents (Claude / Gemini) whose stdout is event JSONL only.
 */
const ONESHOT_STDOUT_MAX_BYTES = 16 * 1024 * 1024
const TRANSIENT_SANDBOX_FILES = [
  'GEMINI.md',
  'CLAUDE.md',
  'AGENTS.md',
  'opencode.json',
  path.join('.gemini', 'settings.json'),
  path.join('.ag', 'mcp.json'),
] as const

type FileSnapshot = {
  relPath: string
  existed: boolean
  content?: Buffer
}

/**
 * M.12 — Compute the PR URL prefix for the current repository.
 * Returns a string like `https://github.com/<owner>/<repo>/pull/` so we only
 * accept PR URLs that belong to THIS repo — not arbitrary github.com URLs that
 * appear in read file outputs / test fixtures.
 *
 * Accepts both HTTPS and SSH remote URLs:
 *   https://github.com/owner/repo.git
 *   git@github.com:owner/repo.git
 *
 * Returns null when the remote cannot be determined (e.g. bare test dirs).
 */
export function currentRepoUrlPrefix(repoRoot: string): string | null {
  try {
    const remote = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd: repoRoot,
      encoding: 'utf8',
    }).trim()
    const m = remote.match(/github\.com[:/]+([^/]+)\/([^/.]+)/)
    if (!m) return null
    return `https://github.com/${m[1]}/${m[2]}/pull/`
  } catch {
    return null
  }
}

function truncateWithEllipsis(str: string, maxLength: number): string {
  if (str.length > maxLength) {
    return str.slice(0, maxLength - 15) + '...[truncated]' // -15 to account for "...[truncated]"
  }
  return str
}

function snapshotTransientFiles(root: string): FileSnapshot[] {
  return TRANSIENT_SANDBOX_FILES.map(relPath => {
    const absPath = path.join(root, relPath)
    if (!fs.existsSync(absPath)) {
      return { relPath, existed: false }
    }
    return {
      relPath,
      existed: true,
      content: fs.readFileSync(absPath),
    }
  })
}

function restoreTransientFiles(root: string, snapshots: FileSnapshot[]): void {
  for (const snapshot of snapshots) {
    const absPath = path.join(root, snapshot.relPath)
    try {
      if (snapshot.existed) {
        fs.mkdirSync(path.dirname(absPath), { recursive: true })
        fs.writeFileSync(absPath, snapshot.content ?? Buffer.alloc(0))
        continue
      }
      if (fs.existsSync(absPath)) {
        fs.unlinkSync(absPath)
      }
    } catch {
      // Best-effort cleanup only — never fail the task on restore.
    }
  }
}

export class Harness {
  /**
   * Injectable PR-URL prefix for the current repo (M.12).
   * Defaults to auto-detecting from `git remote get-url origin` in the sandbox root.
   * Tests can pass a fixed prefix to avoid real git calls.
   */
  private readonly _repoUrlPrefixFn: ((sandboxRoot: string) => string | null) | null

  constructor(opts?: { repoUrlPrefixFn?: (sandboxRoot: string) => string | null }) {
    this._repoUrlPrefixFn = opts?.repoUrlPrefixFn ?? null
  }

  async run(
    agent: CodingAgent,
    toolset: ToolSet,
    session: Session,
    sandbox: Sandbox,
    contextPacket: ContextPacket,
    timeoutMs: number = DEFAULT_AGENT_TIMEOUT_MS,
    idleTimeoutMs: number = DEFAULT_AGENT_IDLE_TIMEOUT_MS
  ): Promise<WorkOutput> {
    const intent = [
      `Run goal: ${contextPacket.runGoal}`,
      `Your task [${contextPacket.taskName}]: ${contextPacket.taskIntent}`,
      `Call task_complete() when your work is done, or task_failed() if you cannot proceed.`,
    ].join('\n')

    const transientFiles = snapshotTransientFiles(sandbox.root)

    // Bootstrap agent — validates requirements and writes config files
    try {
      await agent.bootstrap(sandbox.root)
    } catch (err) {
      restoreTransientFiles(sandbox.root, transientFiles)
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
      restoreTransientFiles(sandbox.root, transientFiles)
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

    // One-shot agents use stdout as their success summary — use a larger cap so
    // verbose runs (e.g. long AG output) don't silently lose leading context.
    // Streaming agents (Claude / Gemini) only need the tail for implicit-complete
    // detection and token parsing, so the 1 MB default is fine for them.
    const outBuffer = agent.isOneShot?.()
      ? new RollingBuffer(ONESHOT_STDOUT_MAX_BYTES)
      : new RollingBuffer()

    // Stream-json side-channel: only for gemini. Parses JSONL events from stdout
    // and routes them into session events so the orchestrator sees tool_call /
    // tool_result / task_complete in real-time. Other agents are unaffected.
    const isGemini = agent.name === 'gemini'
    const streamParser = isGemini
      ? new GeminiStreamJsonParser(
          (evt) => {
            const translated = translate(evt)
            if (translated) {
              session.append(translated.type, translated.payload)
            }
          },
          (line, err) => {
            // Don't fail the run on a single bad line; surface as agent_error.
            session.append('agent_error', {
              source: 'stream-json-parse',
              message: err.message,
              line: line.slice(0, 200),
            })
          },
        )
      : null

    proc.stdout?.on('data', (chunk: Buffer) => {
      outBuffer.push(chunk)
      streamParser?.feed(chunk)
    })

    const { reason, exit_code, signal } = await this._waitForSignal(session, proc, timeoutMs, idleTimeoutMs)

    // Flush any residual partial line the parser may have buffered.
    streamParser?.end()

    // Flush and close the stderr log stream.
    await new Promise<void>((resolve) => {
      stderrStream.end(resolve)
    })

    // Capture and store token usage (best-effort — never throws)
    // Gemini: prefers stream-json RESULT.stats from task_complete event (P41-r4); falls
    //   back to ~/.gemini/tmp/<runId>/chats/*.json (msg.tokens sum) if absent.
    // Claude: parses --output-format stream-json result event from stdout.
    // Opencode: gap — --format json event stream does not expose token counts (see parseOpencodeTokens).
    // Antigravity: intentional — ag does not expose tokens via any CLI surface.
    try {
      const stdout = outBuffer.concat().toString('utf8')
      let tokens: { input_tokens: number; output_tokens: number; cached_tokens: number }
      if (agent.name === 'gemini') {
        // Prefer stream-json stats from the task_complete event when present.
        // Use spread to avoid mutating the session's event array with in-place reverse.
        const completeEvt = [...session.events()]
          .reverse()
          .find((e: any) => e.type === 'task_complete' && e.payload?.source === 'stream-json')
        if (completeEvt) {
          const fromResult = extractGeminiTokensFromResult(completeEvt.payload as any)
          tokens = fromResult ?? await parseGeminiTokens(session.runId)
        } else {
          tokens = await parseGeminiTokens(session.runId)
        }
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

    restoreTransientFiles(sandbox.root, transientFiles)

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

      // M.1 — implicit-completion detection on timeout.
      // If the agent pushed a feature branch or a PR URL appears in stdout, treat as implicit success.
      const implicitResult = await this._detectImplicitComplete(session, sandbox, outBuffer.concat().toString('utf8'), agent.name)
      if (implicitResult) return implicitResult

      const stderr = truncateWithEllipsis(errBuffer.concat().toString('utf8'), 500)
      return {
        status: 'failure',
        summary: `Agent timed out after ${Math.round(timeoutMs / 1000)}s without calling task_complete. stderr: ${stderr}`,
        artifacts: [],
      }
    }

    if (reason === 'idle_timeout' && !session.isComplete()) {
      // M.2 — idle watchdog fired: no tool_call events for > idleTimeoutMs.
      // Check implicit complete before declaring failure.
      const implicitResult = await this._detectImplicitComplete(session, sandbox, outBuffer.concat().toString('utf8'), agent.name)
      if (implicitResult) return implicitResult

      return {
        status: 'failure',
        summary: `Agent killed after ${Math.round(idleTimeoutMs / 1000)}s of inactivity (no tool calls)`,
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

      // M.1 — implicit-completion detection on process exit without task_complete.
      const implicitResult = await this._detectImplicitComplete(session, sandbox, outBuffer.concat().toString('utf8'), agent.name)
      if (implicitResult) return implicitResult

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
    timeoutMs: number,
    idleTimeoutMs: number = DEFAULT_AGENT_IDLE_TIMEOUT_MS
  ): Promise<{ reason: 'complete' | 'process_exit' | 'timeout' | 'idle_timeout'; exit_code: number | null; signal: NodeJS.Signals | null }> {
    return new Promise((resolve) => {
      let done = false
      let capturedExitCode: number | null = null
      let capturedSignal: NodeJS.Signals | null = null

      const finish = (reason: 'complete' | 'process_exit' | 'timeout' | 'idle_timeout') => {
        if (done) return
        done = true
        clearInterval(pollInterval)
        clearTimeout(timeoutHandle)
        resolve({ reason, exit_code: capturedExitCode, signal: capturedSignal })
      }

      // Track timestamp of the last tool_call event to implement the idle watchdog.
      let lastToolCallCount = 0
      let lastActivityTs = Date.now()

      const pollInterval = setInterval(() => {
        if (session.isComplete()) {
          finish('complete')
          return
        }
        // Idle watchdog: check if any new tool_call events have arrived since last poll.
        const toolCalls = session.events().filter(e => e.type === 'tool_call')
        if (toolCalls.length > lastToolCallCount) {
          lastToolCallCount = toolCalls.length
          lastActivityTs = Date.now()
        }
        if (Date.now() - lastActivityTs > idleTimeoutMs) {
          try { proc.kill('SIGTERM') } catch { /* already gone */ }
          finish('idle_timeout')
        }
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

  /**
   * M.12 — Detect implicit task completion when an agent exits/times out without calling task_complete().
   *
   * Fires ONLY when BOTH of the following are true:
   *  1. A PR URL belonging to the CURRENT repository appears in stdout (scoped regex, not
   *     any github.com URL — prevents foreign-repo URLs in test fixtures from triggering).
   *  2. `hasCommitsBeyondBase()` returns true (the worker actually committed code).
   *
   * If only commits but no current-repo PR URL, returns null — implicit-complete does NOT
   * fire on a bare "worker pushed commits but no PR" (that's handled by the salvage path).
   *
   * Returns a WorkOutput with source:'implicit' if detected, or null if nothing found.
   */
  private async _detectImplicitComplete(
    session: Session,
    sandbox: Sandbox,
    stdout: string,
    agentName: string
  ): Promise<WorkOutput | null> {
    // Stream-json path: if the agent already emitted a task_complete event via the parser, treat as success.
    // Use spread to avoid mutating the session's event array with in-place reverse (mirrors token-extraction
    // pattern at harness.ts:234-236).
    const streamComplete = [...session.events()].reverse()
      .find((e: any) => e.type === 'task_complete' && e.payload?.source === 'stream-json')
    if (streamComplete) {
      const diff = await sandbox.diffSinceBase().catch(() => '')
      session.append('run_complete', { status: 'success', exit_code: null, signal: null, ts: new Date().toISOString() })
      return {
        status: 'success',
        diff,
        summary: '[stream-json complete]',
        artifacts: [],
      }
    }

    // M.12 — Scope the regex to the CURRENT repository only.
    const prefixFn = this._repoUrlPrefixFn ?? currentRepoUrlPrefix
    const repoPrefix = prefixFn(sandbox.root)

    let prUrl: string | undefined
    if (repoPrefix) {
      // Build a regex anchored to THIS repo's PR URL prefix.
      const escapedPrefix = repoPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const scopedRe = new RegExp(`${escapedPrefix}\\d+`, 'g')
      const prMatches = stdout.match(scopedRe)
      prUrl = prMatches?.[0]
    }

    // M.12 — AND-gate: BOTH URL (for current repo) AND commits beyond base must be present.
    const hasCommits = sandbox.hasCommitsBeyondBase?.() ?? false

    // If no current-repo PR URL in stdout, return null — don't fire implicit complete.
    if (!prUrl) return null
    // If no commits beyond base, the agent didn't actually write code — return null.
    if (!hasCommits) return null

    const diff = await sandbox.diffSinceBase().catch(() => '')
    const summary = `[implicit complete] PR: ${prUrl}`

    // Emit a structured event so postmortems can see implicit completions.
    session.append('task_complete', { summary, source: 'implicit', prUrl })
    session.append('run_complete', { status: 'success', exit_code: null, signal: null, ts: new Date().toISOString() })

    return {
      status: 'success',
      diff,
      summary,
      artifacts: [],
    }
  }
}

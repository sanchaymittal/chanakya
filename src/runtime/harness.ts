import type { CodingAgent } from '../agents/index'
import type { ToolSet } from './tool-set'
import type { Session } from './session'
import type { Sandbox } from './sandbox'
import type { WorkOutput } from '../types/artifacts'
import type { ContextPacket } from '../types/task'
import { ChanakayMCPServer } from './mcp-server'
import { parseGeminiTokens, parseClaudeTokens } from './token-parser'
import { insertTokenUsage } from '../memory/sqlite'

const POLL_MS = 500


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

    const errChunks: Buffer[] = []
    proc.stderr?.on('data', (chunk: Buffer) => {
      errChunks.push(chunk)
    })

    const outChunks: Buffer[] = []
    proc.stdout?.on('data', (chunk: Buffer) => {
      outChunks.push(chunk)
    })

    const { reason } = await this._waitForSignal(session, proc, timeoutMs)

    // Wait for process to exit naturally (gives Gemini time to flush --output-format json stats)
    // Keep MCP server running so Gemini gets the task_complete "ok" response and exits cleanly
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try { proc.kill('SIGTERM') } catch { /* already gone */ }
        resolve()
      }, 5000)
      proc.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })

    // Stop MCP server after process has exited
    await mcpServer.stop().catch(() => { /* best-effort */ })

    // Capture and store token usage (best-effort — never throws)
    // outChunks now contains full stdout including --output-format json stats
    try {
      const stderr = Buffer.concat(errChunks).toString('utf8')
      const stdout = Buffer.concat(outChunks).toString('utf8')
      const tokens = agent.name === 'gemini'
        ? parseGeminiTokens(stdout)
        : agent.name === 'antigravity'
          ? { input_tokens: 0, output_tokens: 0, cached_tokens: 0 }
          : parseClaudeTokens(stdout)
      insertTokenUsage(session.runId, session.taskId, `subagent:${agent.name}`, tokens)

    } catch (err) {
      console.error('Warning: failed to record token usage:', err)
    }

    if (reason === 'timeout' && !session.isComplete()) {
      const stderr = truncateWithEllipsis(Buffer.concat(errChunks).toString('utf8'), 500)
      return {
        status: 'failure',
        summary: `Agent timed out after ${Math.round(timeoutMs / 1000)}s without calling task_complete. stderr: ${stderr}`,
        artifacts: [],
      }
    }

    if (reason === 'process_exit' && !session.isComplete()) {
      if (agent.isOneShot?.()) {
        // One-shot agents (e.g. antigravity) print their response and exit — they never call
        // task_complete via MCP. Treat a clean process exit as success and use accumulated
        // stdout as the summary.
        const stdout = Buffer.concat(outChunks).toString('utf8')
        session.markComplete(stdout)
        session.append('run_complete', { status: 'success', ts: new Date().toISOString() })
        return {
          status: 'success',
          summary: stdout,
          artifacts: [],
        }
      }
      const stderr = truncateWithEllipsis(Buffer.concat(errChunks).toString('utf8'), 500)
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
    session.append('run_complete', { status: 'success', ts: new Date().toISOString() })

    return {
      status: 'success',
      diff,
      summary: session.completionSummary,
      artifacts: [],
    }
  }

  private _waitForSignal(
    session: Session,
    proc: import('child_process').ChildProcess,
    timeoutMs: number
  ): Promise<{ reason: 'complete' | 'process_exit' | 'timeout' }> {
    return new Promise((resolve) => {
      let done = false

      const finish = (reason: 'complete' | 'process_exit' | 'timeout') => {
        if (done) return
        done = true
        clearInterval(pollInterval)
        clearTimeout(timeoutHandle)
        resolve({ reason })
      }

      const pollInterval = setInterval(() => {
        if (session.isComplete()) finish('complete')
      }, POLL_MS)

      proc.on('exit', () => finish('process_exit'))
      proc.on('error', () => finish('process_exit'))

      const timeoutHandle = setTimeout(() => finish('timeout'), timeoutMs)
    })
  }
}

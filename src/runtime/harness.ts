import type { CodingAgent } from '../agents/index'
import type { ToolSet } from './tool-set'
import type { Session } from './session'
import type { Sandbox } from './sandbox'
import type { WorkOutput } from '../types/artifacts'
import type { ContextPacket } from '../types/task'
import { ChanakayMCPServer } from './mcp-server'

const POLL_MS = 500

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
      if (errChunks.length < 10) errChunks.push(chunk)
    })

    const { reason } = await this._waitForSignal(session, proc, timeoutMs)

    await mcpServer.stop().catch(() => { /* best-effort */ })

    try { proc.kill('SIGTERM') } catch { /* already gone */ }

    if (reason === 'timeout' && !session.isComplete()) {
      return {
        status: 'failure',
        summary: `Agent timed out after ${Math.round(timeoutMs / 1000)}s without calling task_complete`,
        artifacts: [],
      }
    }

    if (reason === 'process_exit' && !session.isComplete()) {
      const stderr = Buffer.concat(errChunks).toString('utf8').slice(0, 500)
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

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
    contextPacket: ContextPacket
  ): Promise<WorkOutput> {
    // Format intent string from context packet
    const intent = [
      `Run goal: ${contextPacket.runGoal}`,
      `Your task [${contextPacket.taskName}]: ${contextPacket.taskIntent}`,
      `Call task_complete() when your work is done, or task_failed() if you cannot proceed.`,
    ].join('\n')

    // Start MCP server
    const mcpServer = new ChanakayMCPServer(toolset, session)
    const { url } = await mcpServer.start()

    session.append('agent_started', { agent: agent.name, mcpUrl: url, ts: new Date().toISOString() })

    // Spawn agent subprocess
    let proc: import('child_process').ChildProcess
    try {
      proc = await agent.start(session.sessionId, url, intent, sandbox.root)
    } catch (err) {
      await mcpServer.stop().catch(() => {})
      throw err
    }

    const errChunks: Buffer[] = []
    proc.stderr?.on('data', (chunk: Buffer) => {
      if (errChunks.length < 10) errChunks.push(chunk) // cap ~5KB
    })

    // Wait for completion or process exit (no timeout)
    const { reason } = await this._waitForSignal(session, proc)

    // Shut down MCP server
    await mcpServer.stop().catch(() => { /* best-effort */ })

    // Kill agent process if still running
    try { proc.kill('SIGTERM') } catch { /* already gone */ }

    if (reason === 'process_exit' && !session.isComplete()) {
      const stderr = Buffer.concat(errChunks).toString('utf8').slice(0, 500)
      return {
        status: 'failure',
        summary: `Agent exited without calling task_complete. stderr: ${stderr}`,
        artifacts: [],
      }
    }

    // Check if task was explicitly failed
    if (session.isFailed()) {
      return {
        status: 'failure',
        summary: session.failureReason,
        artifacts: [],
      }
    }

    // Capture diff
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
    proc: import('child_process').ChildProcess
  ): Promise<{ reason: 'complete' | 'process_exit' }> {
    return new Promise((resolve) => {
      let done = false

      const finish = (reason: 'complete' | 'process_exit') => {
        if (done) return
        done = true
        clearInterval(pollInterval)
        resolve({ reason })
      }

      const pollInterval = setInterval(() => {
        if (session.isComplete()) finish('complete')
      }, POLL_MS)

      proc.on('exit', () => finish('process_exit'))
      proc.on('error', () => finish('process_exit'))
    })
  }
}

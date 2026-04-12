import type { CodingAgent } from '../agents/index'
import type { ToolSet } from './tool-set'
import type { Session } from './session'
import type { Sandbox } from './sandbox'
import type { WorkOutput } from '../types/artifacts'
import { ChanakayMCPServer } from './mcp-server'

const TIMEOUT_MS = 5 * 60 * 1000  // 5 minutes
const POLL_MS = 500

export class Harness {
  async run(
    agent: CodingAgent,
    intent: string,
    toolset: ToolSet,
    session: Session,
    sandbox: Sandbox
  ): Promise<WorkOutput> {
    // Start MCP server
    const mcpServer = new ChanakayMCPServer(toolset, session)
    const { url } = await mcpServer.start()

    session.append('agent_started', { agent: agent.name, mcpUrl: url, ts: new Date().toISOString() })

    // Spawn agent subprocess
    let proc: import('child_process').ChildProcess
    try {
      proc = await agent.start(session.sessionId, url, intent)
    } catch (err) {
      await mcpServer.stop().catch(() => {})
      throw err
    }

    const errChunks: Buffer[] = []
    proc.stderr?.on('data', (chunk: Buffer) => errChunks.push(chunk))

    // Wait for completion, process exit, or timeout
    const { reason } = await this._waitForSignal(session, proc)

    // Shut down MCP server
    await mcpServer.stop().catch(() => { /* best-effort */ })

    // Kill agent process if still running
    try { proc.kill('SIGTERM') } catch { /* already gone */ }

    if (reason === 'timeout') {
      session.append('run_error', { error: 'timeout', ts: new Date().toISOString() })
      return {
        status: 'failure',
        summary: 'Agent timed out after 5 minutes',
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

      const timeoutHandle = setTimeout(() => finish('timeout'), TIMEOUT_MS)

      proc.on('exit', () => finish('process_exit'))
      proc.on('error', () => finish('process_exit'))
    })
  }
}

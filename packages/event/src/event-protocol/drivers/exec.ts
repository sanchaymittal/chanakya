import { spawn } from 'node:child_process'
import type { CEEnvelope, SigBundle } from '../types.js'
import type { NotifyTarget } from '@sanchaymittal/cnk-adapters'

const EXEC_TIMEOUT_MS = 5_000
const EXEC_KILL_GRACE_MS = 1_000

export class ExecError extends Error {
  constructor(public exitCode: number, public stderr: string) {
    super(`exec exited ${exitCode}: ${stderr.slice(0, 256)}`)
  }
}

export async function execDriver(
  target: Extract<NotifyTarget, { kind: 'exec' }>,
  env: CEEnvelope,
  sig: SigBundle | undefined,
): Promise<void> {
  const childEnv: Record<string, string> = {
    ...process.env as Record<string, string>,
    ...(target.env ?? {}),
    CNK_PROTOCOL_VERSION: '1',
    CNK_SUBAGENT_ID: env.subject,
    CNK_EVENT_TYPE: env.type,
    CNK_SEQUENCE: env.sequence,
  }
  if (sig !== undefined) {
    childEnv['CNK_SIGNATURE'] = sig.signature
    childEnv['CNK_NONCE'] = sig.nonce
    childEnv['CNK_TIMESTAMP'] = sig.timestamp
  }

  return await new Promise<void>((resolve, reject) => {
    const child = spawn(target.cmd, target.args ?? [], {
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    child.stdin.on('error', () => { /* swallow EPIPE; child exit code is the source of truth */ })
    let stderr = ''
    let killed = false
    let sigkillTimer: NodeJS.Timeout | undefined
    const sigtermTimer = setTimeout(() => {
      killed = true
      child.kill('SIGTERM')
      sigkillTimer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* ignore */ } }, EXEC_KILL_GRACE_MS)
    }, EXEC_TIMEOUT_MS)
    child.stderr.on('data', chunk => { stderr += String(chunk) })
    child.on('error', err => {
      clearTimeout(sigtermTimer)
      if (sigkillTimer) clearTimeout(sigkillTimer)
      reject(err)
    })
    child.on('exit', (code, signal) => {
      clearTimeout(sigtermTimer)
      if (sigkillTimer) clearTimeout(sigkillTimer)
      if (killed) return reject(new Error(`exec timeout after ${EXEC_TIMEOUT_MS}ms (signal=${signal ?? 'none'})`))
      if (code === 0) return resolve()
      reject(new ExecError(code ?? -1, stderr))
    })
    try {
      child.stdin.write(JSON.stringify(env))
      child.stdin.end()
    } catch (err) {
      reject(err)
    }
  })
}

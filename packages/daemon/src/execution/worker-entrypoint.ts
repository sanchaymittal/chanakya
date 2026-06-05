/**
 * Internal worker entrypoint for `cnk run-subagent --json-file <path>`.
 *
 * The daemon performs trust-boundary setup before spawning this worker:
 * started event, transient notify targets, and pid recording. The worker
 * then boots stores, runs the adapter pump, handles SIGTERM/SIGINT, and
 * removes its own pid row on clean exit.
 */
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { getAborter } from '@sanchaymittal/cnk-storage'
import { bootStores, closeStores } from '@sanchaymittal/cnk-event'
import { PidStore } from '@sanchaymittal/cnk-storage'
import { dispatch, type DispatchInput } from './dispatch.js'

async function waitForStartGate(path: string | undefined, timeoutMs = 30_000): Promise<boolean> {
  if (!path) return true
  if (existsSync(path)) {
    try { unlinkSync(path) } catch { /* best-effort cleanup */ }
    return true
  }
  return await new Promise<boolean>((resolve) => {
    let done = false
    const finish = (ok: boolean): void => {
      if (done) return
      done = true
      clearInterval(interval)
      clearTimeout(timeout)
      process.off('SIGTERM', onSignal)
      process.off('SIGINT', onSignal)
      if (ok) {
        try { unlinkSync(path) } catch { /* best-effort cleanup */ }
      }
      resolve(ok)
    }
    const onSignal = (): void => finish(false)
    const interval = setInterval(() => {
      if (existsSync(path)) finish(true)
    }, 10)
    const timeout = setTimeout(() => finish(false), timeoutMs)
    process.once('SIGTERM', onSignal)
    process.once('SIGINT', onSignal)
  })
}

export async function runWorkerEntrypointCli(argv: string[]): Promise<number> {
  const fileIdx = argv.indexOf('--json-file')
  const jsonIdx = argv.indexOf('--json')
  if ((fileIdx < 0 || !argv[fileIdx + 1]) && (jsonIdx < 0 || !argv[jsonIdx + 1])) {
    process.stderr.write('usage: cnk run-subagent --json-file <payload-path>\n')
    return 1
  }

  let input: DispatchInput
  try {
    const raw = fileIdx >= 0
      ? readFileSync(argv[fileIdx + 1]!, 'utf8')
      : argv[jsonIdx + 1]!
    input = JSON.parse(raw) as DispatchInput
    if (fileIdx >= 0) {
      try { unlinkSync(argv[fileIdx + 1]!) } catch { /* best-effort cleanup */ }
    }
  } catch (err) {
    process.stderr.write(`invalid worker payload: ${err instanceof Error ? err.message : String(err)}\n`)
    return 1
  }

  if (!input._subagentId) {
    process.stderr.write('worker payload must include _subagentId (set by daemon spawner)\n')
    return 1
  }

  if (!(await waitForStartGate(input._startGatePath))) {
    return 1
  }

  await bootStores()

  const result = dispatch(input)
  const onSigterm = (): void => {
    const ac = getAborter(input._subagentId!)
    if (ac) ac.abort()
  }
  process.on('SIGTERM', onSigterm)
  process.on('SIGINT', onSigterm)

  try {
    await result._pumpPromise
  } finally {
    await closeStores()
    process.off('SIGTERM', onSigterm)
    process.off('SIGINT', onSigterm)
    if (input._subagentId) {
      const pidStore = new PidStore()
      await pidStore.boot()
      await pidStore.remove(input._subagentId)
      await pidStore.close()
    }
  }
  return 0
}

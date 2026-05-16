/**
 * Internal worker entrypoint for `cnk run-subagent --json '<DispatchInput>'`.
 *
 * The daemon performs trust-boundary setup before spawning this worker:
 * started event, transient notify targets, and pid recording. The worker
 * then boots stores, runs the adapter pump, handles SIGTERM/SIGINT, and
 * removes its own pid row on clean exit.
 */
import { existsSync, unlinkSync } from 'node:fs'
import { getAborter } from '../subagent-store.js'
import { PidStore } from '../storage/pid-store-jsonl.js'
import { bootStores, closeStores } from '../event-protocol/registry.js'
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
  const idx = argv.indexOf('--json')
  if (idx < 0 || !argv[idx + 1]) {
    process.stderr.write('usage: cnk run-subagent --json <payload>\n')
    return 1
  }

  let input: DispatchInput
  try {
    input = JSON.parse(argv[idx + 1]) as DispatchInput
  } catch (err) {
    process.stderr.write(`invalid --json payload: ${err instanceof Error ? err.message : String(err)}\n`)
    return 1
  }

  if (!input._subagentId) {
    process.stderr.write('--json must include _subagentId (set by daemon spawner)\n')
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

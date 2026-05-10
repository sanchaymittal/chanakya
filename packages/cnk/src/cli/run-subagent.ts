/**
 * `cnk run-subagent --json '<DispatchInput>'` — out-of-process pump child.
 * Daemon `dispatchHandler` spawns this with detached+setsid so the subagent
 * survives daemon death (spec §6.2). The child runs the same in-process
 * dispatch() pump and exits when terminal is written.
 *
 * Setup (subagent_started + createTransientSubs + recordSubagent + pid
 * registration) has already been done by the daemon; child uses _skipSetup
 * + _subagentId to avoid duplicating it.
 */
import { dispatch, type DispatchInput } from '../tools/dispatch.js'
import { getAborter } from '../subagent-store.js'
import { removeSubagent } from '../daemon/pid-store.js'

export async function runSubagentCli(argv: string[]): Promise<number> {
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

  const result = dispatch(input)
  // SIGTERM (from `cancel` handler on the daemon side, or operator) → abort
  // the AbortController. The adapter sees signal.aborted, yields whatever
  // it has, the pump's outer catch synthesizes a terminal error event, and
  // _pumpPromise resolves cleanly. Child exits 0.
  const onSigterm = (): void => {
    const ac = getAborter(input._subagentId!)
    if (ac) ac.abort()
  }
  process.on('SIGTERM', onSigterm)
  process.on('SIGINT', onSigterm)

  await result._pumpPromise
  // Remove the pid-store row on clean exit so stale rows don't accumulate
  // and cannot cause SIGTERM to unrelated processes via PID reuse (T2-4).
  if (input._subagentId) removeSubagent(input._subagentId)
  return 0
}

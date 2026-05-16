#!/usr/bin/env bun
import { runDispatchCli } from './cli/dispatch.js'
import { runRunCli } from './cli/run.js'
import { runCancelCli } from './cli/cancel.js'
import { runSubCli } from './cli/sub.js'
import { runRotateCli } from './cli/rotate.js'
import { runTailCli } from './cli/tail.js'
import { runStatusCli } from './cli/status.js'
import { runUsageCli } from './cli/usage.js'
import { runDaemonCli } from './cli/daemon-cmd.js'
import { runWorkerEntrypointCli } from './execution/worker-entrypoint.js'
import { startMcpShim } from './mcp/shim.js'

const cmd = process.argv[2]
const rest = process.argv.slice(3)

const route: Record<string, (a: string[]) => Promise<number>> = {
  run: runRunCli,
  dispatch: runDispatchCli,
  cancel: runCancelCli,
  sub: runSubCli,
  rotate: runRotateCli,
  tail: runTailCli,
  status: runStatusCli,
  usage: runUsageCli,
  daemon: runDaemonCli,
  // C1 — `cnk run-subagent --json '{...}'` is the out-of-process pump child
  // spawned by the daemon. Not user-facing; spec §6.2.
  'run-subagent': runWorkerEntrypointCli,
  serve: async () => { await startMcpShim(); return 0 },
}

const fn = route[cmd ?? '']
if (!fn) {
  process.stderr.write('usage: cnk <run|dispatch|cancel|sub|rotate|tail|status|usage|daemon|serve> ...\n')
  process.exit(1)
}
fn(rest).then((code) => process.exit(code)).catch((err) => {
  process.stderr.write(`cnk ${cmd} failed: ${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(2)
})

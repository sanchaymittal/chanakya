#!/usr/bin/env bun
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runDispatchCli } from './cli/dispatch.js'
import { runRunCli } from './cli/run.js'
import { runCancelCli } from './cli/cancel.js'
import { runSubCli } from './cli/sub.js'
import { runRotateCli } from './cli/rotate.js'
import { runTailCli } from './cli/tail.js'
import { runStatusCli } from './cli/status.js'
import { runUsageCli } from './cli/usage.js'
import { runTranscriptCli } from './cli/transcript.js'
import { runDaemonCli } from './cli/daemon-cmd.js'
import { runWorkerEntrypointCli } from './execution/worker-entrypoint.js'
import { startMcpShim } from './mcp/shim.js'

export type CliRoute = (a: string[]) => Promise<number>

export async function launchTui(): Promise<void> {
  const mod = await import('./tui/cli.js')
  await mod.main()
}

const defaultRoutes: Record<string, CliRoute> = {
  run: runRunCli,
  dispatch: runDispatchCli,
  cancel: runCancelCli,
  sub: runSubCli,
  rotate: runRotateCli,
  tail: runTailCli,
  status: runStatusCli,
  usage: runUsageCli,
  transcript: runTranscriptCli,
  daemon: runDaemonCli,
  // C1 — `cnk run-subagent --json '{...}'` is the out-of-process pump child
  // spawned by the daemon. Not user-facing; spec §6.2.
  'run-subagent': runWorkerEntrypointCli,
  serve: async () => { await startMcpShim(); return 0 },
}

export interface RunCliOptions {
  binName?: string
  launchTui?: () => Promise<void>
  routes?: Partial<Record<string, CliRoute>>
  writeErr?: (s: string) => void
}

export async function runCli(argv: string[], opts: RunCliOptions = {}): Promise<number> {
  const binName = opts.binName ?? basename(process.argv[1] ?? 'cnk')
  const openTui = opts.launchTui ?? launchTui
  const writeErr = opts.writeErr ?? ((s) => process.stderr.write(s))
  const routes = { ...defaultRoutes, ...(opts.routes ?? {}) }

  if (binName === 'cnkcli') {
    await openTui()
    return 0
  }

  const cmd = argv[0]
  const rest = argv.slice(1)
  if (cmd === undefined || cmd === 'tui') {
    await openTui()
    return 0
  }

  const fn = routes[cmd]
  if (!fn) {
    writeErr('usage: cnk [tui] | <run|dispatch|cancel|sub|rotate|tail|status|usage|transcript|daemon|serve> ...\n')
    return 1
  }
  return await fn(rest)
}

async function main(): Promise<void> {
  try {
    const code = await runCli(process.argv.slice(2))
    process.exit(code)
  } catch (err) {
    const cmd = process.argv[2] ?? 'tui'
    process.stderr.write(`cnk ${cmd} failed: ${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(2)
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  void main()
}

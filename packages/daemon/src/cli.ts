#!/usr/bin/env bun
import { realpathSync } from 'node:fs'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'

export type CliRoute = (a: string[]) => Promise<number>
export type CliRouteLoader = () => Promise<CliRoute>

export async function launchTui(): Promise<void> {
  const mod = await import('./tui/cli.js')
  await mod.main()
}

const defaultRouteLoaders: Record<string, CliRouteLoader> = {
  run: async () => (await import('./cli/run.js')).runRunCli,
  dispatch: async () => (await import('./cli/dispatch.js')).runDispatchCli,
  cancel: async () => (await import('./cli/cancel.js')).runCancelCli,
  sub: async () => (await import('./cli/sub.js')).runSubCli,
  rotate: async () => (await import('./cli/rotate.js')).runRotateCli,
  tail: async () => (await import('./cli/tail.js')).runTailCli,
  status: async () => (await import('./cli/status.js')).runStatusCli,
  usage: async () => (await import('./cli/usage.js')).runUsageCli,
  transcript: async () => (await import('./cli/transcript.js')).runTranscriptCli,
  worktree: async () => (await import('./cli/worktree.js')).runWorktreeCli,
  daemon: async () => (await import('./cli/daemon-cmd.js')).runDaemonCli,
  // C1 — `cnk run-subagent --json '{...}'` is the out-of-process pump child
  // spawned by the daemon. Not user-facing; spec §6.2.
  'run-subagent': async () => (await import('./execution/worker-entrypoint.js')).runWorkerEntrypointCli,
  serve: async () => async () => {
    const { startMcpShim } = await import('./mcp/shim.js')
    await startMcpShim()
    return 0
  },
}

export interface RunCliOptions {
  binName?: string
  launchTui?: () => Promise<void>
  routes?: Partial<Record<string, CliRoute>>
  routeLoaders?: Partial<Record<string, CliRouteLoader>>
  writeErr?: (s: string) => void
}

function isMainModule(argvPath: string | undefined, modulePath: string): boolean {
  if (argvPath === undefined) return false
  try {
    return realpathSync(argvPath) === realpathSync(modulePath)
  } catch {
    return argvPath === modulePath
  }
}

export async function runCli(argv: string[], opts: RunCliOptions = {}): Promise<number> {
  const binName = opts.binName ?? basename(process.argv[1] ?? 'cnk')
  const openTui = opts.launchTui ?? launchTui
  const writeErr = opts.writeErr ?? ((s) => process.stderr.write(s))
  const routeLoaders = { ...defaultRouteLoaders, ...(opts.routeLoaders ?? {}) }
  const routeOverrides = opts.routes ?? {}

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

  const fn = routeOverrides[cmd] ?? (await routeLoaders[cmd]?.())
  if (!fn) {
    writeErr('usage: cnk [tui] | <run|dispatch|cancel|sub|rotate|tail|status|usage|transcript|worktree|daemon|serve> ...\n')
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

if (isMainModule(process.argv[1], fileURLToPath(import.meta.url))) {
  void main()
}

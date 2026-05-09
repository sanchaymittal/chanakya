import { UdsClient } from '../client/uds-client.js'
import { ensureDaemonRunning } from '../client/spawn.js'
import { sockPath } from '../client/paths.js'
import { createRequire } from 'node:module'

const _require = createRequire(import.meta.url)
const pkg = _require('../../package.json') as { version: string }

export interface DispatchCliOptions { expectedVersion?: string; writeOut?: (s: string) => void; spawnFn?: () => Promise<void> }

export async function runDispatchCli(argv: string[], opts: DispatchCliOptions = {}): Promise<number> {
  const expected = opts.expectedVersion ?? pkg.version
  const writeOut = opts.writeOut ?? ((s) => process.stdout.write(s))
  const args: Record<string, string> = {}
  for (let i = 0; i < argv.length; i += 2) args[argv[i].replace(/^--/, '')] = argv[i + 1] ?? ''

  // C3 — --input-json escape hatch: full payload as JSON, overrides individual
  // flags. Useful when calling from scripts that already serialize payloads.
  let payload: Record<string, unknown>
  if (args['input-json']) {
    try { payload = JSON.parse(args['input-json']) as Record<string, unknown> }
    catch (err) { process.stderr.write(`invalid --input-json: ${err instanceof Error ? err.message : String(err)}\n`); return 1 }
    if (!payload.intent || !payload.agent) { process.stderr.write('--input-json must contain intent + agent\n'); return 1 }
  } else {
    if (!args.intent || !args.agent) {
      process.stderr.write(
        'usage: cnk dispatch --intent <txt> --agent <name> [--model <id>] [--cwd <dir>]\n' +
        '  [--permission-mode default|plan|acceptEdits|bypassPermissions]\n' +
        '  [--sandbox-mode read-only|workspace-write|danger-full-access]\n' +
        '  --notify-exec <cmd> | --notify-file <path>  (required)\n' +
        '  [--parent-context-json <json>]\n' +
        '  [--input-json <full-payload-json>]\n',
      )
      return 1
    }
    if (!args['notify-file'] && !args['notify-exec']) {
      process.stderr.write(
        '--notify-exec <cmd> or --notify-file <path> required.\n' +
        'cnk dispatches MUST commit to a push-delivery target (zero-token-burn architecture).\n' +
        'Recommended: --notify-exec /abs/handler.sh (true push, CE envelope on stdin). ' +
        'Ad-hoc shell fallback: --notify-file /tmp/cnk-out-$$.json then `cat` post-done.\n',
      )
      return 1
    }
    payload = { intent: args.intent, agent: args.agent }
    if (args.model) payload.model = args.model
    if (args.cwd) payload.cwd = args.cwd
    if (args['permission-mode']) payload.permissionMode = args['permission-mode']
    if (args['sandbox-mode']) payload.sandboxMode = args['sandbox-mode']
    // validateTarget (mcp-tools/subscribe.ts) requires flat
    // {kind:'file', path} / {kind:'exec', cmd} — not nested under `target`.
    const notify: Array<{ kind: 'file'; path: string } | { kind: 'exec'; cmd: string }> = []
    if (args['notify-exec']) notify.push({ kind: 'exec', cmd: args['notify-exec'] })
    if (args['notify-file']) notify.push({ kind: 'file', path: args['notify-file'] })
    payload.notify = notify
    if (args['parent-context-json']) {
      try { payload.parentContext = JSON.parse(args['parent-context-json']) }
      catch (err) { process.stderr.write(`invalid --parent-context-json: ${err instanceof Error ? err.message : String(err)}\n`); return 1 }
    }
  }

  await ensureDaemonRunning({ spawnFn: opts.spawnFn ?? defaultSpawn, expectedVersion: expected })
  const client = new UdsClient(sockPath())
  try {
    const r = await client.call<{ subagentId: string }>('dispatch', payload)
    writeOut(JSON.stringify(r) + '\n')
    return 0
  } finally { await client.close() }
}

async function defaultSpawn(): Promise<void> {
  const { spawn } = await import('node:child_process')
  spawn(process.execPath, [new URL('../cli.js', import.meta.url).pathname, 'daemon', 'start', '--detach'], { detached: true, stdio: 'ignore' }).unref()
  await new Promise((r) => setTimeout(r, 250))
}

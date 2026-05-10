import { UdsClient } from '../client/uds-client.js'
import { ensureDaemonRunning } from '../client/spawn.js'
import { sockPath } from '../client/paths.js'
import { createRequire } from 'node:module'

const _require = createRequire(import.meta.url)
const pkg = _require('../../package.json') as { version: string }

export interface SubCliOptions { expectedVersion?: string; writeOut?: (s: string) => void; spawnFn?: () => Promise<void> }

const METHOD: Record<string, string> = { create: 'subscribe', delete: 'unsubscribe', list: 'list_subscriptions', ping: 'sub_ping' }

export async function runSubCli(argv: string[], opts: SubCliOptions = {}): Promise<number> {
  const expected = opts.expectedVersion ?? pkg.version
  const writeOut = opts.writeOut ?? ((s) => process.stdout.write(s))
  const action = argv[0]
  const method = METHOD[action ?? '']
  if (!method) { process.stderr.write('usage: cnk sub (create|delete|list|ping) [args...]\n'); return 1 }
  const params: Record<string, string> = {}
  for (let i = 1; i < argv.length; i += 2) params[argv[i].replace(/^--/, '')] = argv[i + 1] ?? ''

  // Backwards-compat: README previously documented --id for delete/ping; handlers
  // read input.subId. Remap --id → --subId so old callers don't silently fail.
  if ((action === 'delete' || action === 'ping') && params.id !== undefined && params.subId === undefined) {
    params.subId = params.id
    delete params.id
  }

  let payload: Record<string, unknown>
  if (action === 'create') {
    // Build nested target from flat --kind/--path/--cmd/--args/--env flags.
    // Passing flat {kind, path} to subscribe() causes validateTarget(input.target)
    // to throw "target must be an object" because input.target is undefined.
    const { kind, path: fpath, cmd, args: fargs, env: fenv, filter, signed, oneShot, consumerLabel, expiresAt } = params
    if (!kind) { process.stderr.write('usage: cnk sub create --kind file|exec --filter <cesql> [--path <abs>|--cmd <cmd>] ...\n'); return 1 }
    if (!filter) { process.stderr.write('usage: cnk sub create --kind file|exec --filter <cesql> [target flags]\n'); return 1 }
    let target: Record<string, unknown>
    if (kind === 'file') {
      if (!fpath) { process.stderr.write('--path required for --kind file\n'); return 1 }
      target = { kind: 'file', path: fpath }
    } else if (kind === 'exec') {
      if (!cmd) { process.stderr.write('--cmd required for --kind exec\n'); return 1 }
      target = { kind: 'exec', cmd }
      if (fargs) {
        try { target.args = JSON.parse(fargs) as unknown }
        catch (err) { process.stderr.write(`invalid --args: ${err instanceof Error ? err.message : String(err)}\n`); return 1 }
      }
      if (fenv) {
        try { target.env = JSON.parse(fenv) as unknown }
        catch (err) { process.stderr.write(`invalid --env: ${err instanceof Error ? err.message : String(err)}\n`); return 1 }
      }
    } else {
      process.stderr.write(`unknown --kind ${kind}; expected file|exec\n`); return 1
    }
    payload = { filter, target }
    if (signed !== undefined) payload.signed = signed === 'true'
    if (oneShot !== undefined) payload.oneShot = oneShot === 'true'
    if (consumerLabel !== undefined) payload.consumerLabel = consumerLabel
    if (expiresAt !== undefined) payload.expiresAt = expiresAt
  } else {
    payload = params
  }

  await ensureDaemonRunning({ spawnFn: opts.spawnFn ?? defaultSpawn, expectedVersion: expected })
  const client = new UdsClient(sockPath())
  try {
    const r = await client.call(method, payload)
    writeOut(JSON.stringify(r) + '\n'); return 0
  } finally { await client.close() }
}

async function defaultSpawn(): Promise<void> {
  const { spawn } = await import('node:child_process')
  spawn(process.execPath, [new URL('../cli.js', import.meta.url).pathname, 'daemon', 'start', '--detach'], { detached: true, stdio: 'ignore' }).unref()
  await new Promise((r) => setTimeout(r, 250))
}

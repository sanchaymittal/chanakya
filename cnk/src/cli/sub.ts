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
  await ensureDaemonRunning({ spawnFn: opts.spawnFn ?? defaultSpawn, expectedVersion: expected })
  const client = new UdsClient(sockPath())
  try {
    const r = await client.call(method, params)
    writeOut(JSON.stringify(r) + '\n'); return 0
  } finally { await client.close() }
}

async function defaultSpawn(): Promise<void> {
  const { spawn } = await import('node:child_process')
  spawn(process.execPath, [new URL('../cli.js', import.meta.url).pathname, 'daemon', 'start', '--detach'], { detached: true, stdio: 'ignore' }).unref()
  await new Promise((r) => setTimeout(r, 250))
}

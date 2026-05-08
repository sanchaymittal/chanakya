import { UdsClient } from '../client/uds-client.js'
import { ensureDaemonRunning } from '../client/spawn.js'
import { sockPath } from '../client/paths.js'
import { createRequire } from 'node:module'

const _require = createRequire(import.meta.url)
const pkg = _require('../../package.json') as { version: string }

export interface RotateCliOptions { expectedVersion?: string; writeOut?: (s: string) => void; spawnFn?: () => Promise<void> }

export async function runRotateCli(_argv: string[], opts: RotateCliOptions = {}): Promise<number> {
  const expected = opts.expectedVersion ?? pkg.version
  const writeOut = opts.writeOut ?? ((s) => process.stdout.write(s))
  await ensureDaemonRunning({ spawnFn: opts.spawnFn ?? defaultSpawn, expectedVersion: expected })
  const client = new UdsClient(sockPath())
  try {
    const r = await client.call('rotate_signing_key', {})
    writeOut(JSON.stringify(r) + '\n'); return 0
  } finally { await client.close() }
}

async function defaultSpawn(): Promise<void> {
  const { spawn } = await import('node:child_process')
  spawn(process.execPath, [new URL('../cli.js', import.meta.url).pathname, 'daemon', 'start', '--detach'], { detached: true, stdio: 'ignore' }).unref()
  await new Promise((r) => setTimeout(r, 250))
}

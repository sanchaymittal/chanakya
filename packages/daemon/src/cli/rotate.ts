import { UdsClient } from '../transport/uds-client.js'
import { ensureDaemonRunning } from '../runtime/daemon.js'
import { sockPath } from '../runtime/state-paths.js'
import { createRequire } from 'node:module'

const _require = createRequire(import.meta.url)
const pkg = _require('../../package.json') as { version: string }

export interface RotateCliOptions { expectedVersion?: string; writeOut?: (s: string) => void; spawnFn?: () => Promise<void> }

export async function runRotateCli(argv: string[], opts: RotateCliOptions = {}): Promise<number> {
  const expected = opts.expectedVersion ?? pkg.version
  const writeOut = opts.writeOut ?? ((s) => process.stdout.write(s))

  // Parse --subId from argv (mirrors dispatch.ts flag parser style).
  const args: Record<string, string> = {}
  for (let i = 0; i < argv.length; i += 2) args[argv[i].replace(/^--/, '')] = argv[i + 1] ?? ''

  if (!args.subId) {
    process.stderr.write('usage: cnk rotate --subId <subId>\n')
    return 1
  }

  await ensureDaemonRunning({ spawnFn: opts.spawnFn, expectedVersion: expected })
  const client = new UdsClient(sockPath())
  try {
    const r = await client.call('rotate_signing_key', { subId: args.subId })
    writeOut(JSON.stringify(r) + '\n'); return 0
  } finally { await client.close() }
}

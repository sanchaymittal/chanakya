import { UdsClient } from '../transport/uds-client.js'
import { ensureDaemonRunning } from '../runtime/daemon.js'
import { sockPath } from '../runtime/state-paths.js'
import { createRequire } from 'node:module'

const _require = createRequire(import.meta.url)
const pkg = _require('../../package.json') as { version: string }

export interface CancelCliOptions { expectedVersion?: string; writeOut?: (s: string) => void; spawnFn?: () => Promise<void> }

export async function runCancelCli(argv: string[], opts: CancelCliOptions = {}): Promise<number> {
  const expected = opts.expectedVersion ?? pkg.version
  const writeOut = opts.writeOut ?? ((s) => process.stdout.write(s))
  const id = argv[0]
  if (!id) { process.stderr.write('usage: cnk cancel <subagentId>\n'); return 1 }
  await ensureDaemonRunning({ spawnFn: opts.spawnFn, expectedVersion: expected })
  const client = new UdsClient(sockPath())
  try {
    const r = await client.call('cancel', { subagentId: id })
    writeOut(JSON.stringify(r) + '\n'); return 0
  } finally { await client.close() }
}

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { UdsClient } from '@sanchaymittal/cnk/dist/transport/uds-client.js'
import { ensureDaemonRunning } from '@sanchaymittal/cnk/dist/runtime/daemon.js'
import { sockPath } from '@sanchaymittal/cnk/dist/runtime/state-paths.js'
import { createRequire } from 'node:module'
import { DaemonClient } from '../../src/daemon/client.js'
import { loadSubagents } from '../../src/hooks/useSubagents.js'

const _require = createRequire(import.meta.url)
const cnkVer = (_require('@sanchaymittal/cnk/package.json') as { version: string }).version

describe('dispatch round-trip', () => {
  let dir: string
  let prevCliPath: string | undefined
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cnkcli-int-'))
    prevCliPath = process.env.CNK_CLI_PATH
    process.env.CNK_HOME = dir
  })
  afterEach(async () => {
    try {
      const uds = new UdsClient(sockPath())
      await uds.call('shutdown', {}).catch(() => {})
      await uds.close()
    } catch {
      /* ignore */
    }
    rmSync(dir, { recursive: true, force: true })
    delete process.env.CNK_HOME
    if (prevCliPath === undefined) delete process.env.CNK_CLI_PATH
    else process.env.CNK_CLI_PATH = prevCliPath
  })

  it('dispatched mock subagent appears in loadSubagents within 1s', async () => {
    process.env.CNK_CLI_PATH = _require.resolve('@sanchaymittal/cnk/dist/cli.js')
    await ensureDaemonRunning({ expectedVersion: cnkVer })
    const uds = new UdsClient(sockPath())
    const client = new DaemonClient(uds)
    // notify[] is required at the daemon trust boundary (validateDispatchInput).
    // Use a file target into the temp dir so the test never creates outside it.
    const notifyPath = path.join(dir, 'notify.ndjson')
    const id = await client.dispatch({
      agent: 'mock',
      intent: 'noop',
      cwd: dir,
      notify: [{ kind: 'file', path: notifyPath }],
    } as never)
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    const start = Date.now()
    let rows: ReturnType<typeof loadSubagents> = []
    while (Date.now() - start < 1000) {
      rows = loadSubagents(() => true, () => Date.now())
      if (rows.find((r) => r.subagentId === id)) break
      await new Promise((r) => setTimeout(r, 50))
    }
    expect(rows.find((r) => r.subagentId === id)).toBeTruthy()
    await client.close()
  }, 10000)
})

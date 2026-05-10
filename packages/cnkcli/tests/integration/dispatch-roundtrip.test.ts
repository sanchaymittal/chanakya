import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { UdsClient } from '@sanchaymittal/cnk/dist/client/uds-client.js'
import { ensureDaemonRunning } from '@sanchaymittal/cnk/dist/client/spawn.js'
import { sockPath } from '@sanchaymittal/cnk/dist/client/paths.js'
import { createRequire } from 'node:module'
import { DaemonClient } from '../../src/daemon/client.js'
import { loadSubagents } from '../../src/hooks/useSubagents.js'

const _require = createRequire(import.meta.url)
const cnkVer = (_require('@sanchaymittal/cnk/package.json') as { version: string }).version

describe('dispatch round-trip', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cnkcli-int-'))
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
  })

  it('dispatched mock subagent appears in loadSubagents within 1s', async () => {
    await ensureDaemonRunning({
      spawnFn: async () => {
        spawn(
          process.execPath,
          [_require.resolve('@sanchaymittal/cnk/dist/cli.js'), 'daemon', 'start', '--detach'],
          { detached: true, stdio: 'ignore', env: { ...process.env, CNK_HOME: dir } },
        ).unref()
        await new Promise((r) => setTimeout(r, 250))
      },
      expectedVersion: cnkVer,
    })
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

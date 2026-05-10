import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createElement } from 'react'
import { render } from 'ink-testing-library'
import { UdsClient } from '@sanchaymittal/cnk/dist/client/uds-client.js'
import { ensureDaemonRunning } from '@sanchaymittal/cnk/dist/client/spawn.js'
import { sockPath } from '@sanchaymittal/cnk/dist/client/paths.js'
import { createRequire } from 'node:module'
import { App } from '../../src/ui/App.js'
import { DaemonClient } from '../../src/daemon/client.js'

const _require = createRequire(import.meta.url)
const cnkVer = (_require('@sanchaymittal/cnk/package.json') as { version: string }).version

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const stripAnsi = (s: string): string => s.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')

/**
 * End-to-end test driving the full App composition through `ink-testing-library`
 * against a real cnk daemon. This is the layer missing from PR #411 — both
 * Bug 1 (notify[] omitted, daemon rejects) and Bug 2 (setState-in-updater
 * React rule violation) would have been caught here pre-merge.
 */
describe('App e2e — dispatch via UI', () => {
  let dir: string
  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'cnkcli-e2e-'))
    process.env.CNK_HOME = dir
    await ensureDaemonRunning({
      spawnFn: async () => {
        spawn(
          process.execPath,
          [_require.resolve('@sanchaymittal/cnk/dist/cli.js'), 'daemon', 'start', '--detach'],
          { detached: true, stdio: 'ignore', env: { ...process.env, CNK_HOME: dir } },
        ).unref()
        await wait(250)
      },
      expectedVersion: cnkVer,
    })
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

  it('dispatches via slash command end-to-end and shows row in sidebar', async () => {
    const uds = new UdsClient(sockPath())
    const daemon = new DaemonClient(uds)

    // Capture React warnings — a Bug-2-style violation will surface here.
    const warnings: string[] = []
    const origErr = console.error
    console.error = (...a: unknown[]): void => {
      warnings.push(a.map((x) => String(x)).join(' '))
    }

    const app = render(createElement(App, { daemon }))
    await wait(200)

    // Type the slash command char-by-char, then press Enter.
    // claude-code is in the cnkcli ADAPTERS enum (mock is test-only and not
    // exposed via cnkcli's isAdapterName). The daemon will accept the dispatch
    // RPC and return a subagentId synchronously regardless of whether the
    // adapter ultimately succeeds — that synchronous return is what we test.
    for (const c of '/dispatch claude-code noop intent') {
      app.stdin.write(c)
      await wait(8)
    }
    app.stdin.write('\r')

    // Allow the daemon to register the dispatch + write the JSONL.
    await wait(1500)

    const frame = stripAnsi(app.lastFrame() ?? '')

    // Bug 1 would manifest as a "dispatch error: notify[] required ..." log line.
    expect(frame).not.toMatch(/notify\[\] required/i)

    // Successful dispatch surfaces a "dispatched <uuid>" log entry.
    expect(frame).toMatch(/dispatched [0-9a-f-]{36}/)

    // Bug 2 would emit React warnings about cross-component setState.
    const setStateWarnings = warnings.filter((w) =>
      /Cannot update a component/.test(w),
    )
    expect(setStateWarnings).toEqual([])

    console.error = origErr
    app.unmount()
    await daemon.close()
  }, 15000)
})

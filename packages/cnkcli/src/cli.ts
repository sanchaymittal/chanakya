import { createCliRenderer } from '@opentui/core'
import { createRoot } from '@opentui/react'
import { UdsClient } from '@sanchaymittal/cnk/dist/client/uds-client.js'
import { ensureDaemonRunning } from '@sanchaymittal/cnk/dist/client/spawn.js'
import { sockPath } from '@sanchaymittal/cnk/dist/client/paths.js'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import React from 'react'
import { App } from './ui/App.js'
import { DaemonClient } from './daemon/client.js'

const _require = createRequire(import.meta.url)
const cnkPkg = _require('@sanchaymittal/cnk/package.json') as { version: string }

async function defaultSpawn(): Promise<void> {
  // cnk daemon must run under Node, NOT Bun: it depends on better-sqlite3
  // which is incompatible with Bun runtime (88 baseline cnk test failures
  // under Bun confirm this). cnkcli itself runs under Bun (opentui FFI
  // requirement) — so `process.execPath` here is `bun`. Using it for the
  // daemon spawn made the daemon crash silently on better-sqlite3 import,
  // never wrote cnkd.json, spawn.ts timed out with "no cnkd.json after
  // spawn". Fall through to `node` (overridable via CNK_NODE_PATH for
  // users with custom Node installs).
  const nodePath = process.env.CNK_NODE_PATH ?? 'node'
  spawn(
    nodePath,
    [_require.resolve('@sanchaymittal/cnk/dist/cli.js'), 'daemon', 'start', '--detach'],
    { detached: true, stdio: 'ignore' },
  ).unref()
  await new Promise((r) => setTimeout(r, 250))
}

export async function main(): Promise<void> {
  await ensureDaemonRunning({ spawnFn: defaultSpawn, expectedVersion: cnkPkg.version })
  const uds = new UdsClient(sockPath())
  const daemon = new DaemonClient(uds)

  const renderer = await createCliRenderer({
    exitOnCtrlC: false,
    useMouse: false,
  })

  // opentui owns terminal setup/teardown — alt-screen, raw mode, restore on exit.
  // The Ink-era alt-screen-buffer manual escape writes (PR #416) are now redundant.
  createRoot(renderer).render(React.createElement(App, { daemon }))

  // Fallback signal handler: opentui's exitOnCtrlC:false defers Ctrl-C to the
  // App component's quit wiring. Until App handles SIGINT explicitly, trigger
  // renderer.destroy() so the lifecycle promise below still resolves and the
  // process can exit cleanly. Idempotent — destroy() handles repeat calls.
  const onSignal = (): void => {
    renderer.destroy?.()
  }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)
  process.once('SIGHUP', onSignal)

  // opentui emits 'destroy' when the renderer is torn down (CliRenderEvents.DESTROY
  // = "destroy"). App's quit handler calls renderer.destroy() which resolves this.
  await new Promise<void>((resolve) => {
    renderer.on('destroy', resolve)
  })

  await daemon.close()
}

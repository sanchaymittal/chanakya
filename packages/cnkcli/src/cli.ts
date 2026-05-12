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
  spawn(
    process.execPath,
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

  // Wait for explicit user-driven quit. opentui emits 'destroy' when the renderer
  // is torn down (CliRenderEvents.DESTROY = "destroy"). The App's quit handler
  // calls renderer.destroy() which resolves this promise.
  await new Promise<void>((resolve) => {
    renderer.on('destroy', resolve)
  })

  await daemon.close()
}

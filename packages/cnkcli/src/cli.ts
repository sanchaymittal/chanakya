import React from 'react'
import { render } from 'ink'
import { UdsClient } from '@sanchaymittal/cnk/dist/client/uds-client.js'
import { ensureDaemonRunning } from '@sanchaymittal/cnk/dist/client/spawn.js'
import { sockPath } from '@sanchaymittal/cnk/dist/client/paths.js'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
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
  const app = render(React.createElement(App, { daemon }))
  await app.waitUntilExit()
  await daemon.close()
}

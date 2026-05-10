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

/**
 * Switch the terminal into the alternate screen buffer (vim / htop / less
 * pattern). Without this, Ink renders inline against the main scrollback —
 * each redraw on a tall TUI leaves the previous frame's box borders behind
 * as scrollback "stains" because Ink's cursor-up-and-clear can't always
 * reclaim taller-than-terminal output. Alt-screen gives Ink a fresh,
 * scroll-isolated canvas; on exit the user's pre-cnkcli terminal state is
 * restored exactly.
 */
const ALT_SCREEN_ENTER = '\x1b[?1049h\x1b[H'
const ALT_SCREEN_LEAVE = '\x1b[?1049l'

let altScreenActive = false
function enterAltScreen(): void {
  if (altScreenActive) return
  if (!process.stdout.isTTY) return // headless / piped — leave plain rendering
  process.stdout.write(ALT_SCREEN_ENTER)
  altScreenActive = true
}
function leaveAltScreen(): void {
  if (!altScreenActive) return
  process.stdout.write(ALT_SCREEN_LEAVE)
  altScreenActive = false
}

export async function main(): Promise<void> {
  await ensureDaemonRunning({ spawnFn: defaultSpawn, expectedVersion: cnkPkg.version })
  const uds = new UdsClient(sockPath())
  const daemon = new DaemonClient(uds)

  // Restore terminal on every exit path — clean exit, throw, signal.
  process.on('exit', leaveAltScreen)
  const onSignal = (code: number): void => {
    leaveAltScreen()
    process.exit(code)
  }
  process.on('SIGINT', () => onSignal(130))
  process.on('SIGTERM', () => onSignal(143))
  process.on('SIGHUP', () => onSignal(129))

  enterAltScreen()
  try {
    const app = render(React.createElement(App, { daemon }))
    await app.waitUntilExit()
  } finally {
    leaveAltScreen()
    await daemon.close()
  }
}

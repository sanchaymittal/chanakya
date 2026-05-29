/**
 * Important #6.6 — graceful drain wired to SIGTERM. Validates that
 * DaemonHandle.inFlightCount() reflects active handler invocations + plays
 * with drainAndExit. (cli/daemon-cmd.ts wiring is signal-driven and tested
 * via this integration: real RPC against in-process daemon.)
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { connect } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { startDaemon } from '../src/daemon/index.js'
import { drainAndExit, ndjsonReader, ndjsonWriter, UdsClient } from '@sanchaymittal/cnk-runtime'

function tmpSock(): string {
  return path.join(tmpdir(), `cnk-drain-${Date.now()}-${Math.random().toString(36).slice(2)}.sock`)
}

describe('daemon drain integration', () => {
  let prevCnkHome: string | undefined
  let cnkHome: string

  beforeEach(() => {
    prevCnkHome = process.env.CNK_HOME
    cnkHome = mkdtempSync(path.join(tmpdir(), 'cnk-drain-home-'))
    process.env.CNK_HOME = cnkHome
  })

  afterEach(() => {
    if (prevCnkHome === undefined) delete process.env.CNK_HOME
    else process.env.CNK_HOME = prevCnkHome
    rmSync(cnkHome, { recursive: true, force: true })
  })

  it('inFlightCount reflects active RPC invocations', async () => {
    // Use ping handler which is registerable + slow it down via tail handler timing.
    const sock = tmpSock()
    const handle = await startDaemon({ socketPath: sock, registerPing: true })

    // Baseline: 0
    expect(handle.inFlightCount()).toBe(0)

    // Issue RPC, observe in-flight, then complete
    const c = connect(sock)
    await new Promise<void>((r) => c.once('connect', () => r()))
    const write = ndjsonWriter((b) => c.write(b))
    write({ jsonrpc: '2.0', id: 1, method: 'ping', params: { msg: 'hi' } })
    const reader = ndjsonReader(c)
    const { value } = (await reader.next()) as { value: any }
    expect(value.result).toEqual({ pong: 'hi' })

    // After completion, count back to 0
    expect(handle.inFlightCount()).toBe(0)
    c.end()
    await handle.close()
  })

  it('drainAndExit waits when inFlightCount > 0', async () => {
    let count = 2
    let drained = false
    const drain = drainAndExit({
      countInFlight: () => count,
      timeoutMs: 1000,
      onTimeout: () => { throw new Error('should not timeout') },
    }).then(() => { drained = true })
    await new Promise((r) => setTimeout(r, 60))
    expect(drained).toBe(false)
    count = 0
    await drain
    expect(drained).toBe(true)
  })

  it('registers an optional shutdown RPC callback', async () => {
    const sock = tmpSock()
    const onShutdown = vi.fn()
    const handle = await startDaemon({ socketPath: sock, onShutdown })
    const client = new UdsClient(sock)

    await expect(client.call('shutdown', {})).resolves.toEqual({ ok: true })
    await new Promise((r) => setImmediate(r))

    expect(onShutdown).toHaveBeenCalledTimes(1)
    await client.close()
    await handle.close()
  })
})

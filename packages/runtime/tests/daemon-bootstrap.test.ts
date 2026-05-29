import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startDaemon } from '../../daemon/src/daemon/index.js'
import { SUPPORTED_ADAPTERS } from '@sanchaymittal/cnk-adapters'
import { getSubStore } from '@sanchaymittal/cnk-event'
import { readCnkdJson } from '../src/daemon/cnkd-json.js'

describe('startDaemon', () => {
  let prev: string | undefined
  let home: string

  beforeEach(() => {
    prev = process.env.CNK_HOME
    home = fs.mkdtempSync(path.join(tmpdir(), 'cnk-bootstrap-home-'))
    process.env.CNK_HOME = home
  })

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true })
    if (prev === undefined) delete process.env.CNK_HOME
    else process.env.CNK_HOME = prev
  })

  it('returns a handle with close()', async () => {
    const handle = await startDaemon({ inProcess: true })
    expect(handle).toHaveProperty('close')
    expect(typeof handle.close).toBe('function')
    await handle.close()
  })

  it('boots the event-protocol registry + GC tick', async () => {
    const handle = await startDaemon({ inProcess: true })
    // Phase 3 replaced getRegistry() with typed store getters.
    // getSubStore() throws if bootStores() has not been called —
    // so a successful call here proves the daemon booted the stores.
    const subStore = getSubStore()
    expect(subStore).toBeDefined()
    // gcTickHandle removed from DaemonHandle (was void-typed dead field; GC
    // is still started internally, just not exposed on the handle).
    expect(handle).not.toHaveProperty('gcTickHandle')
    await handle.close()
  })

  it('exposes the supported adapter set on the daemon handle', async () => {
    const handle = await startDaemon({ inProcess: true })
    expect(handle.adapters).toEqual(SUPPORTED_ADAPTERS)
    await handle.close()
  })

  it('listens on UDS and responds to ping', async () => {
    const sock = path.join(tmpdir(), `cnk-bootstrap-${Date.now()}.sock`)
    const handle = await startDaemon({ socketPath: sock, registerPing: true })
    await new Promise((r) => setTimeout(r, 50))
    const result = await new Promise<unknown>((resolve, reject) => {
      const c = net.connect(sock)
      c.on('error', reject)
      c.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { msg: 'hi' } }) + '\n')
      let buf = ''
      c.on('data', (d) => { buf += d.toString('utf8'); const nl = buf.indexOf('\n'); if (nl >= 0) { resolve(JSON.parse(buf.slice(0, nl))); c.end() } })
    })
    expect((result as { result: { pong: string } }).result.pong).toBe('hi')
    await handle.close()
  })
})

describe('startDaemon singleton ownership', () => {
  const home = path.join(tmpdir(), `cnk-daemon-lock-${Date.now()}`)
  let prev: string | undefined

  beforeEach(() => {
    prev = process.env.CNK_HOME
    process.env.CNK_HOME = home
    fs.mkdirSync(path.join(home, 'cnkd.lock.d'), { recursive: true })
    fs.writeFileSync(path.join(home, 'cnkd.lock.d', 'pid'), String(process.ppid))
  })

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true })
    if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME
  })

  it('refuses to start a socket daemon when another live process owns the singleton lock', async () => {
    const sock = path.join(home, 'cnkd.sock')
    let handle: Awaited<ReturnType<typeof startDaemon>> | undefined
    let err: unknown
    try {
      handle = await startDaemon({ socketPath: sock })
    } catch (caught) {
      err = caught
    } finally {
      await handle?.close()
    }

    expect(err).toBeInstanceOf(Error)
    expect(String(err)).toContain('another cnk daemon owns the singleton lock')
  })
})

// Regression: cnkd.json must be written BEFORE bootStores() so concurrent
// clients can see the daemon process is alive while stores hydrate. Previously
// the registry was written only after bootStores + startRpcServer, which made
// cnkd.json appear ~18s late on machines with large JSONL state (1k+ subagent
// records) and tripped the client's readyTimeoutMs.
describe('startDaemon boot order', () => {
  const home = path.join(tmpdir(), `cnk-bootorder-${Date.now()}`)
  let prev: string | undefined
  beforeEach(() => {
    prev = process.env.CNK_HOME
    process.env.CNK_HOME = home
    fs.mkdirSync(home, { recursive: true })
  })
  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true })
    if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME
    vi.restoreAllMocks()
  })

  it('writes cnkd.json before bootStores completes', async () => {
    const sock = path.join(home, 'cnkd.sock')
    let cnkdJsonAtBootStart: ReturnType<typeof readCnkdJson> = null
    const registry = await import('@sanchaymittal/cnk-event')
    const realBoot = registry.bootStores
    vi.spyOn(registry, 'bootStores').mockImplementation(async () => {
      // Snapshot whether cnkd.json exists at the moment bootStores BEGINS.
      // With the fix it must already be written; pre-fix it would be null.
      cnkdJsonAtBootStart = readCnkdJson()
      return realBoot()
    })
    const handle = await startDaemon({ socketPath: sock })
    try {
      expect(cnkdJsonAtBootStart).not.toBeNull()
      expect(cnkdJsonAtBootStart?.pid).toBe(process.pid)
      expect(cnkdJsonAtBootStart?.sockPath).toBe(sock)
    } finally {
      await handle.close()
    }
  })
})

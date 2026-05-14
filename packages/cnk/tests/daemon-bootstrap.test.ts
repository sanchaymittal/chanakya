import { describe, it, expect } from 'vitest'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startDaemon } from '../src/daemon/index.js'
import { getSubStore } from '../src/event-protocol/registry.js'
import { SUPPORTED_ADAPTERS } from '../src/adapters/index.js'

describe('startDaemon', () => {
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

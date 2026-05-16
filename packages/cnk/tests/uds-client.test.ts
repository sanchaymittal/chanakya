import { describe, it, expect } from 'vitest'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startRpcServer } from '../src/transport/uds-server.js'
import { UdsClient } from '../src/transport/uds-client.js'

describe('UdsClient', () => {
  it('round-trips a method call', async () => {
    const sock = path.join(tmpdir(), `cnk-client-${Date.now()}.sock`)
    const stop = await startRpcServer(sock, { echo: async (p: { msg: string }) => p })
    const client = new UdsClient(sock)
    const r = await client.call<{ msg: string }>('echo', { msg: 'hi' })
    expect(r).toEqual({ msg: 'hi' })
    await client.close()
    await stop()
  })

  it('rejects on JSON-RPC error', async () => {
    const sock = path.join(tmpdir(), `cnk-client-err-${Date.now()}.sock`)
    const stop = await startRpcServer(sock, { boom: async () => { throw new Error('nope') } })
    const client = new UdsClient(sock)
    await expect(client.call('boom', {})).rejects.toThrow(/nope/)
    await client.close()
    await stop()
  })
})

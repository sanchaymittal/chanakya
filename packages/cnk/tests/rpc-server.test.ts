import { describe, it, expect } from 'vitest'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startRpcServer } from '../src/transport/uds-server.js'
import { connect } from 'node:net'
import { ndjsonReader, ndjsonWriter } from '../src/transport/ndjson-framing.js'

function tmpSock(): string {
  return path.join(tmpdir(), `cnk-test-${Date.now()}-${Math.random().toString(36).slice(2)}.sock`)
}

describe('rpc server', () => {
  it('dispatches a registered method', async () => {
    const sock = tmpSock()
    const stop = await startRpcServer(sock, {
      ping: async (params: { msg: string }) => ({ pong: params.msg }),
    })
    const c = connect(sock)
    const write = ndjsonWriter((b) => c.write(b))
    write({ jsonrpc: '2.0', id: 1, method: 'ping', params: { msg: 'hi' } })
    const reader = ndjsonReader(c)
    const { value } = await reader.next()
    expect(value).toEqual({ jsonrpc: '2.0', id: 1, result: { pong: 'hi' } })
    c.end()
    await stop()
  })

  it('returns -32601 for unknown method', async () => {
    const sock = tmpSock()
    const stop = await startRpcServer(sock, {})
    const c = connect(sock)
    const write = ndjsonWriter((b) => c.write(b))
    write({ jsonrpc: '2.0', id: 7, method: 'nope', params: {} })
    const { value } = (await ndjsonReader(c).next()) as { value: any }
    expect(value).toEqual({ jsonrpc: '2.0', id: 7, error: { code: -32601, message: 'method not found' } })
    c.end()
    await stop()
  })

  it('returns -32001 with data when handler throws', async () => {
    const sock = tmpSock()
    const stop = await startRpcServer(sock, {
      boom: async () => { const e = new Error('quota'); ;(e as any).data = { adapter: 'gemini' }; throw e },
    })
    const c = connect(sock)
    const write = ndjsonWriter((b) => c.write(b))
    write({ jsonrpc: '2.0', id: 9, method: 'boom', params: {} })
    const { value } = (await ndjsonReader(c).next()) as { value: any }
    expect(value.error.code).toBe(-32001)
    expect(value.error.message).toContain('quota')
    expect(value.error.data).toEqual({ adapter: 'gemini' })
    c.end()
    await stop()
  })
})

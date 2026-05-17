/**
 * C5 — JSON-RPC 2.0 §5.1 parse-error compliance.
 * Server must respond with -32700 on malformed JSON, NOT destroy the connection.
 * Connection stays alive for next valid frame.
 */
import { describe, it, expect } from 'vitest'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { connect } from 'node:net'
import { startRpcServer } from '../src/transport/uds-server.js'
import { ndjsonReader } from '../src/transport/ndjson-framing.js'

function tmpSock(): string {
  return path.join(tmpdir(), `cnk-c5-${Date.now()}-${Math.random().toString(36).slice(2)}.sock`)
}

describe('rpc server parse error (-32700)', () => {
  it('emits -32700 on malformed JSON and stays alive', async () => {
    const sock = tmpSock()
    const stop = await startRpcServer(sock, {
      ping: async (p: { msg: string }) => ({ pong: p.msg }),
    })
    const c = connect(sock)
    await new Promise<void>((r) => c.once('connect', () => r()))

    // 1. Send malformed line
    c.write('{not valid json\n')
    const reader = ndjsonReader(c)
    const first = (await reader.next()) as { value: any }
    expect(first.value).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'parse error' },
    })

    // 2. Connection still works — send valid frame
    c.write(JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'ping', params: { msg: 'alive' } }) + '\n')
    const second = (await reader.next()) as { value: any }
    expect(second.value).toEqual({ jsonrpc: '2.0', id: 99, result: { pong: 'alive' } })

    c.end()
    await stop()
  })
})

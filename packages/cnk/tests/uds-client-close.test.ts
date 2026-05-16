/**
 * C4 — UdsClient pending Promises leak.
 * When socket closes (server crash, malformed input, intentional close),
 * pending entries must reject. Previously they hung forever.
 */
import { describe, it, expect } from 'vitest'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { UdsClient } from '../src/transport/uds-client.js'
import { startRpcServer } from '../src/transport/uds-server.js'

describe('UdsClient pending rejection', () => {
  it('rejects pending call when socket is destroyed mid-flight', async () => {
    const sock = path.join(tmpdir(), `cnk-c4-${Date.now()}-${Math.random().toString(36).slice(2)}.sock`)
    const stop = await startRpcServer(sock, {
      hang: (): Promise<unknown> => new Promise(() => { /* never */ }),
    })
    const client = new UdsClient(sock)
    const pending = client.call('hang', {})
    await new Promise((r) => setTimeout(r, 50)) // let request reach server
    // Simulate daemon crash — destroy the underlying socket. OS close
    // event fires on the client socket → drain pending.
    ;(client as unknown as { sock: { destroy(): void } }).sock.destroy()
    await expect(pending).rejects.toThrow(/closed|disconnect/i)
    // stop() calls server.close(), which waits for all connections to end.
    // The server-side IIFE is stuck awaiting the never-resolving hang handler,
    // so we fire-and-forget stop() — the test process will GC the server on exit.
    stop().catch(() => {})
  })

  it('rejects in-flight calls when client.close() is called mid-flight', async () => {
    const sock = path.join(tmpdir(), `cnk-c4b-${Date.now()}-${Math.random().toString(36).slice(2)}.sock`)
    const stop = await startRpcServer(sock, {
      hang: (): Promise<unknown> => new Promise(() => { /* never */ }),
    })
    const client = new UdsClient(sock)
    const pending = client.call('hang', {})
    await new Promise((r) => setTimeout(r, 50))
    await client.close()
    await expect(pending).rejects.toThrow(/closed|disconnect/i)
    // Same reasoning: server-side hang handler never resolves so server.close()
    // waits indefinitely. Fire-and-forget to avoid blocking the test.
    stop().catch(() => {})
  })

  it('rejects new call after close', async () => {
    const sock = path.join(tmpdir(), `cnk-c4c-${Date.now()}-${Math.random().toString(36).slice(2)}.sock`)
    const stop = await startRpcServer(sock, { ping: async () => ({ ok: true }) })
    const client = new UdsClient(sock)
    await client.close()
    await expect(client.call('ping', {})).rejects.toThrow(/closed|disconnect/i)
    await stop()
  })
})

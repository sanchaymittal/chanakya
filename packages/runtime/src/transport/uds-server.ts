import net from 'node:net'
import fs from 'node:fs'
import { ndjsonReader, ndjsonWriter, NdjsonParseError } from './ndjson-framing.js'

export type Handler = (params: any) => Promise<unknown>
export type HandlerMap = Record<string, Handler>

/** Callable stop with an inFlightCount property. Backward compatible with
 * existing call-sites that just do `await stop()`. */
export interface RpcStop {
  (): Promise<void>
  /** Count of handler invocations currently awaiting a result. */
  inFlightCount(): number
}

export async function startRpcServer(socketPath: string, handlers: HandlerMap): Promise<RpcStop> {
  try { fs.unlinkSync(socketPath) } catch { /* sock not present */ }

  let inFlight = 0

  const server = net.createServer((socket) => {
    const write = ndjsonWriter((b) => socket.write(b))
    ;(async () => {
      try {
        for await (const frame of ndjsonReader(socket)) {
          if (frame instanceof NdjsonParseError) {
            // JSON-RPC 2.0 §5.1 — parse error: respond with -32700 + id:null,
            // do not destroy the connection.
            write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })
            continue
          }
          const req = frame as { jsonrpc?: string; id?: number | string; method?: string; params?: any }
          if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
            write({ jsonrpc: '2.0', id: req.id ?? null, error: { code: -32600, message: 'invalid request' } })
            continue
          }
          const handler = handlers[req.method]
          if (!handler) {
            write({ jsonrpc: '2.0', id: req.id ?? null, error: { code: -32601, message: 'method not found' } })
            continue
          }
          inFlight++
          try {
            const result = await handler(req.params ?? {})
            write({ jsonrpc: '2.0', id: req.id ?? null, result })
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            const data = (err as { data?: unknown })?.data
            write({ jsonrpc: '2.0', id: req.id ?? null, error: { code: -32001, message: msg, data } })
          } finally {
            inFlight--
          }
        }
      } catch { socket.destroy() }
    })()
  })

  // Important #13 — TOCTOU race: listen() creates socket with default mode;
  // chmod after listen leaves a window during which other users could
  // connect. Set umask BEFORE listen so the socket is born 0600. Restore
  // umask after.
  const prevUmask = process.umask(0o077)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => {
      try { fs.chmodSync(socketPath, 0o600) } catch { /* belt-and-suspenders */ }
      resolve()
    })
  })
  process.umask(prevUmask)

  const stop = (async (): Promise<void> => {
    await new Promise<void>((resolve) => { server.close(() => resolve()) })
    try { fs.unlinkSync(socketPath) } catch { /* already gone */ }
  }) as RpcStop
  stop.inFlightCount = (): number => inFlight
  return stop
}

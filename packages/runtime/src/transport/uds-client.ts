import net from 'node:net'
import { ndjsonReader, ndjsonWriter } from './ndjson-framing.js'

interface Pending { resolve(v: unknown): void; reject(e: Error): void }

export class UdsClient {
  private sock!: net.Socket
  private write!: (v: unknown) => void
  private nextId = 1
  private pending = new Map<number, Pending>()
  private connected!: Promise<void>
  private closed = false

  constructor(socketPath: string) {
    this.sock = net.connect(socketPath)
    this.write = ndjsonWriter((b) => this.sock.write(b))
    this.connected = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.sock.destroy()
        reject(new Error('connection timeout'))
      }, 5000)
      this.sock.once('connect', () => {
        clearTimeout(timeout)
        resolve()
      })
      this.sock.once('error', (err) => {
        clearTimeout(timeout)
        reject(err)
      })
    })
    // C4 — drain pending on disconnect. Without these listeners every
    // in-flight call() Promise hangs forever when the daemon dies or the
    // socket closes mid-RPC.
    const drain = (reason: string): void => {
      if (this.closed) return
      this.closed = true
      const err = new Error(reason)
      for (const p of this.pending.values()) p.reject(err)
      this.pending.clear()
    }
    this.sock.on('close', () => drain('connection closed'))
    this.sock.on('error', () => drain('connection error'))
    ;(async () => {
      try {
        for await (const frame of ndjsonReader(this.sock)) {
          const f = frame as { id?: number; result?: unknown; error?: { message: string; data?: unknown } }
          if (typeof f.id !== 'number') continue
          const p = this.pending.get(f.id)
          if (!p) continue
          this.pending.delete(f.id)
          if (f.error) { const e = new Error(f.error.message); ;(e as any).data = f.error.data; p.reject(e) }
          else p.resolve(f.result)
        }
      } catch { /* socket closed — pending already drained by 'close' handler */ }
    })()
  }

  async call<T>(method: string, params: unknown): Promise<T> {
    if (this.closed) throw new Error('connection closed')
    await this.connected
    if (this.closed) throw new Error('connection closed')
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as never, reject })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  async close(): Promise<void> {
    if (this.closed) return
    // C4 — use destroy() rather than end() so the socket closes immediately
    // even when the server-side handler is still running (e.g. a hung RPC).
    // end() sends a FIN but waits for the remote side to close its half,
    // which a hung handler never does → the promise would hang forever.
    // destroy() closes both halves unconditionally; the 'close' event fires
    // promptly and the drain() handler above rejects any in-flight pending calls.
    await new Promise<void>((r) => {
      this.sock.once('close', () => r())
      this.sock.destroy()
    })
  }
}

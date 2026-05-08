import net from 'node:net'
import { ndjsonReader, ndjsonWriter } from '../rpc/ndjson-framing.js'

interface Pending { resolve(v: unknown): void; reject(e: Error): void }

export class UdsClient {
  private sock!: net.Socket
  private write!: (v: unknown) => void
  private nextId = 1
  private pending = new Map<number, Pending>()
  private connected!: Promise<void>

  constructor(socketPath: string) {
    this.sock = net.connect(socketPath)
    this.write = ndjsonWriter((b) => this.sock.write(b))
    this.connected = new Promise((resolve, reject) => {
      this.sock.once('connect', () => resolve())
      this.sock.once('error', reject)
    })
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
      } catch { /* socket closed */ }
    })()
  }

  async call<T>(method: string, params: unknown): Promise<T> {
    await this.connected
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as never, reject })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  async close(): Promise<void> { await new Promise<void>((r) => { this.sock.end(); this.sock.once('close', () => r()) }) }
}

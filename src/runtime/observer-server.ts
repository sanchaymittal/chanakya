// src/runtime/observer-server.ts
import * as http from 'http'
import * as fs from 'fs'
import * as path from 'path'
import type { RunState, TaskNode } from '../types/task'
import type { RunBus, AnyListener } from './run-bus'
import { getEventsSince } from '../memory/sqlite'

/** Terminal bus events — when either fires, open SSE streams are closed. */
const TERMINAL_EVENTS = new Set(['run:finished', 'run:failed'])

export class ObserverServer {
  private _server: http.Server | null = null
  private _port = 0
  private _url = ''

  get port(): number { return this._port }
  get url(): string { return this._url }

  constructor(
    private readonly runId: string,
    private readonly getState: () => { status: RunState; tasks: TaskNode[]; threads: any[] },
    /** Optional RunBus — when present, GET /events streams live bus events via SSE. */
    private readonly bus?: RunBus
  ) {}

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        if (req.method !== 'GET') {
          res.writeHead(405)
          res.end()
          return
        }

        const reqPath = req.url ? new URL(req.url, 'http://localhost').pathname : '/'

        if (reqPath === '/events') {
          this._handleSSE(req, res)
          return
        }

        if (reqPath !== '/') {
          res.writeHead(404)
          res.end()
          return
        }

        try {
          const state = this.getState()
          const body = JSON.stringify({
            runId: this.runId,
            status: state.status,
            tasks: state.tasks.map(t => ({
              taskId: t.taskId,
              name: t.name,
              status: t.status,
              dependsOn: t.dependsOn,
              ...(t.summary !== undefined ? { summary: t.summary } : {}),
            })),
            threads: state.threads,
          })
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(body)
        } catch (error) {
          console.error('Error in ObserverServer request handler:', error)
          res.writeHead(500)
          res.end()
        }
      })

      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number }
        this._port = addr.port
        this._url = `http://127.0.0.1:${this._port}`
        this._server = server

        try {
          const urlFile = path.join(process.cwd(), '.chanakya', 'runs', this.runId, 'observer-url')
          fs.mkdirSync(path.dirname(urlFile), { recursive: true })
          fs.writeFileSync(urlFile, this._url, 'utf8')
        } catch (err) {
          server.close(() => reject(err))
          return
        }

        resolve()
      })

      server.once('error', reject)
    })
  }

  stop(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this._server) { resolve(); return }
      const server = this._server
      this._server = null
      server.close(err => {
        if (err && (err as NodeJS.ErrnoException).code === 'ERR_SERVER_NOT_RUNNING') resolve()
        else if (err) reject(err)
        else resolve()
      })
    })
  }

  /** Handle GET /events — Server-Sent Events stream sourced from the RunBus.
   *
   * Accepts an optional `?since=<id>` query parameter. When present:
   *  1. Subscribe to the bus first (buffer live events so none are missed).
   *  2. Replay all SQL events with id > sinceId in id-ascending order.
   *  3. Flush buffered live events whose id > maxReplayId (deduplicates overlap).
   *  4. Forward subsequent live events as normal.
   *
   * The id in live bus payloads is the SQL row id written by Session.append —
   * guaranteed > any previously replayed id because SQL is written before emit.
   */
  private _handleSSE(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (!this.bus) {
      // No bus injected — not available in this configuration
      res.writeHead(503, { 'Content-Type': 'text/plain' })
      res.end('SSE not available: no bus attached to ObserverServer')
      return
    }

    // Parse ?since=<id> from the URL
    const url = new URL(req.url ?? '/events', 'http://localhost')
    const sinceParam = url.searchParams.get('since')
    const sinceId = sinceParam !== null ? parseInt(sinceParam, 10) : undefined

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    })
    // Flush headers immediately so the client sees the 200 + headers before any events arrive
    res.flushHeaders()

    const writeSse = (payload: unknown): boolean => {
      const line = `data: ${JSON.stringify(payload)}\n\n`
      try {
        res.write(line)
        return true
      } catch {
        return false
      }
    }

    // Buffer live events from the bus while we replay historical events.
    // Once replay is done, bufferedLive is set to null and we emit directly.
    let bufferedLive: Array<{ event: string; args: unknown[] }> | null =
      sinceId !== undefined ? [] : null

    let replayMaxId = 0

    const listener: AnyListener = (event: string, ...args: unknown[]) => {
      if (bufferedLive !== null) {
        // Still in replay phase — buffer this live event
        bufferedLive.push({ event, args })
        return
      }

      const ok = writeSse({ event, args })
      if (!ok) cleanup()

      // Close the stream on terminal events
      if (TERMINAL_EVENTS.has(event)) {
        cleanup()
        res.end()
      }
    }

    const cleanup = () => {
      this.bus!.offAny(listener)
    }

    // Unsubscribe when the client disconnects
    req.on('close', () => {
      cleanup()
    })

    // Subscribe first — captures live events from this point forward
    this.bus.onAny(listener)

    if (sinceId !== undefined) {
      // Replay historical events from SQL, then flush buffered live events
      try {
        const rows = getEventsSince(this.runId, sinceId)
        for (const row of rows) {
          if (row.id > replayMaxId) replayMaxId = row.id
          let payloadParsed: unknown
          try { payloadParsed = JSON.parse(row.payload) } catch { payloadParsed = row.payload }
          writeSse({ event: row.type, args: [{ id: row.id, runId: row.run_id, threadId: row.thread_id, payload: payloadParsed, ts: row.ts, schema_version: row.schema_version }], replayed: true })
        }
      } catch (err) {
        console.error('ObserverServer: getEventsSince failed during replay:', err)
      }

      // Flush buffered live events whose id > replayMaxId (dedup overlap)
      const toFlush = bufferedLive!
      bufferedLive = null // switch to direct emit

      for (const { event, args } of toFlush) {
        // Extract id from the first arg if Session.append set it
        const firstArg = args[0] as Record<string, unknown> | undefined
        const liveId = typeof firstArg?.id === 'number' ? firstArg.id : undefined
        if (liveId !== undefined && liveId <= replayMaxId) {
          // Already replayed from SQL — skip to avoid duplicate
          continue
        }
        const ok = writeSse({ event, args })
        if (!ok) { cleanup(); return }
        if (TERMINAL_EVENTS.has(event)) {
          cleanup()
          res.end()
          return
        }
      }
    }
  }
}

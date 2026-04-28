// src/runtime/observer-server.ts
import * as http from 'http'
import * as fs from 'fs'
import * as path from 'path'
import type { RunState, TaskNode } from '../types/task'
import type { RunBus, AnyListener } from './run-bus'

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

        if (req.url === '/events') {
          this._handleSSE(req, res)
          return
        }

        if (req.url !== '/') {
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

  /** Handle GET /events — Server-Sent Events stream sourced from the RunBus. */
  private _handleSSE(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (!this.bus) {
      // No bus injected — not available in this configuration
      res.writeHead(503, { 'Content-Type': 'text/plain' })
      res.end('SSE not available: no bus attached to ObserverServer')
      return
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    })
    // Flush headers immediately so the client sees the 200 + headers before any events arrive
    res.flushHeaders()

    const listener: AnyListener = (event: string, ...args: unknown[]) => {
      const payload = { event, args }
      const line = `data: ${JSON.stringify(payload)}\n\n`
      try {
        res.write(line)
      } catch {
        // res may have been closed concurrently — clean up
        cleanup()
      }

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

    this.bus.onAny(listener)
  }
}

// src/runtime/observer-server.ts
import * as http from 'http'
import * as fs from 'fs'
import * as path from 'path'
import type { RunState, TaskNode } from '../types/task'

export class ObserverServer {
  private _server: http.Server | null = null
  private _port = 0
  private _url = ''

  get port(): number { return this._port }
  get url(): string { return this._url }

  constructor(
    private readonly runId: string,
    private readonly getState: () => { status: RunState; tasks: TaskNode[]; threads: any[] }
  ) {}

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        if (req.method !== 'GET' || req.url !== '/') {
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
}

import http from 'http'
import { randomUUID } from 'crypto'
import type { AddressInfo } from 'net'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import type { ToolSet } from './tool-set'
import type { Session } from './session'
import { version as pkgVersion } from '../../package.json'
import { deriveToolKind } from '../agents/adapter'

export class ChanakayMCPServer {
  private _httpServer: http.Server
  private _mcpServer: Server
  private _transports = new Map<string, StreamableHTTPServerTransport>()

  constructor(private toolset: ToolSet, private session: Session) {
    this._mcpServer = new Server(
      { name: 'chanakya-toolset', version: pkgVersion },
      { capabilities: { tools: {} } }
    )

    this._mcpServer.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: this.toolset.definitions().map(def => ({
        name: def.name,
        description: def.description,
        inputSchema: def.inputSchema,
      })),
    }))

    this._mcpServer.setRequestHandler(CallToolRequestSchema, async (req) => {
      const { name, arguments: args } = req.params
      this.session.append('tool_call', { tool: name, input: args, toolKind: deriveToolKind(name), ts: new Date().toISOString() })
      try {
        const result = await this.toolset.execute(name, args ?? {})
        this.session.append('tool_result', { tool: name, output: result.slice(0, 500), ts: new Date().toISOString() })
        return { content: [{ type: 'text' as const, text: result }], isError: false }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.session.append('tool_result', { tool: name, error: msg, ts: new Date().toISOString() })
        return { content: [{ type: 'text' as const, text: `Error: ${msg}` }], isError: true }
      }
    })

    this._httpServer = http.createServer(async (req, res) => {
      try {
        await this._handleRequest(req, res)
      } catch (err) {
        res.writeHead(500)
        res.end(String(err))
      }
    })
  }

  private async _handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = req.url ?? '/'
    const sessionId = req.headers['mcp-session-id'] as string | undefined

    if (req.method === 'POST' && url === '/mcp') {
      let rawBody: string
      try {
        rawBody = await readBody(req)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (msg === 'Request body too large') {
          res.writeHead(413, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Request body too large' }))
          return
        }
        throw err
      }
      let parsedBody: unknown
      if (rawBody) {
        try {
          parsedBody = JSON.parse(rawBody)
        } catch (error) {
          console.error('Error parsing JSON request body:', error)
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Invalid JSON body' }))
          return
        }
      }
      let transport = sessionId ? this._transports.get(sessionId) : undefined

      if (!transport) {
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (id) => {
            this._transports.set(id, transport!)
            transport!.onclose = () => { this._transports.delete(id) }
          },
        })
        await this._mcpServer.connect(transport)
      }

      await transport.handleRequest(req, res, parsedBody)
    } else if (req.method === 'GET' && url === '/mcp') {
      // Per MCP spec: GET /mcp opens an SSE stream for server→client notifications.
      // Chanakya is request/response only — no server-pushed notifications — so
      // we return 405. Per @modelcontextprotocol/sdk client (streamableHttp.js:101-103),
      // 405 is the documented "no SSE here, carry on" signal; any other code
      // (incl. 404) throws StreamableHTTPError and breaks dispatch.
      res.writeHead(405)
      res.end('Method Not Allowed: SSE stream not supported')
    } else if (req.method === 'DELETE' && url === '/mcp') {
      const transport = sessionId ? this._transports.get(sessionId) : undefined
      if (!transport) {
        res.writeHead(404)
        res.end('Session not found')
        return
      }
      await transport.handleRequest(req, res, undefined)
      if (sessionId) this._transports.delete(sessionId)
    } else {
      res.writeHead(404)
      res.end('Not found')
    }
  }

  async start(): Promise<{ port: number; url: string }> {
    await new Promise<void>((resolve, reject) => {
      this._httpServer.listen(0, '127.0.0.1', () => resolve())
      this._httpServer.once('error', reject)
    })
    const { port } = this._httpServer.address() as AddressInfo
    // Include the `/mcp` path so SDK clients (Gemini SDK adapter et al.) POST
    // to the actual handler — POSTs to `/` return 404 (see _handleRequest).
    return { port, url: `http://127.0.0.1:${port}/mcp` }
  }

  async stop(): Promise<void> {
    for (const transport of this._transports.values()) {
      try {
        (transport as unknown as { close?: () => void }).close?.()
      } catch (error) {
        console.error('Error closing MCP transport:', error)
      }
    }
    await new Promise<void>((resolve) => this._httpServer.close(() => resolve()))
  }
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

const MAX_BODY_BYTES = 1_048_576 // 1 MB

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = ''
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'))
        return
      }
      data += chunk.toString('utf8')
    })
    req.on('end', () => resolve(data))
    req.on('error', reject)
  })
}



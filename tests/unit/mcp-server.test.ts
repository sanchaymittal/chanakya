import { describe, it, expect, vi } from 'vitest'
import net from 'net'
import { ChanakayMCPServer } from '../../src/runtime/mcp-server'
import { ToolSet } from '../../src/runtime/tool-set'
import { Session } from '../../src/runtime/session'

function makeEmptyToolset(): ToolSet {
  return {
    getTools: () => [],
    callTool: async () => 'tool_result',
    addTool: () => {},
  } as unknown as ToolSet
}

function makeTestSession(): Session {
  return {
    sessionId: 'test-session-id',
    append: vi.fn(),
    isComplete: vi.fn(() => false),
    isFailed: vi.fn(() => false),
    failureReason: '',
    completionSummary: '',
  } as unknown as Session
}

describe('readBody size cap', () => {
  it('rejects bodies larger than 1 MB with HTTP 413', async () => {
    // Start a real ChanakayMCPServer against a minimal toolset
    const session = makeTestSession()
    const toolset = makeEmptyToolset()
    const srv = new ChanakayMCPServer(toolset, session)
    const { url } = await srv.start()

    // Send a 2 MB body — `url` already includes the `/mcp` path
    const oversized = 'x'.repeat(2 * 1024 * 1024)
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversized,
    })
    await srv.stop()

    expect(res.status).toBe(413)
    const json = await res.json() as { error: string }
    expect(json.error).toMatch(/too large/i)
  })
})

describe('F-10: inline listen(0) — no freePort race window', () => {
  it('starts on a random OS-assigned port without a separate close+re-listen', async () => {
    // Spy on net.createServer to assert it is NOT called during start()
    // (the old freePort() helper used net.createServer to probe for a free port).
    const createServerSpy = vi.spyOn(net, 'createServer')

    const session = makeTestSession()
    const toolset = makeEmptyToolset()
    const srv = new ChanakayMCPServer(toolset, session)
    const { port, url } = await srv.start()
    await srv.stop()

    // net.createServer should not have been called — no probe server is spun up
    expect(createServerSpy).not.toHaveBeenCalled()
    createServerSpy.mockRestore()

    // The returned port must be a valid TCP port and the URL must include it
    expect(port).toBeGreaterThan(0)
    expect(port).toBeLessThanOrEqual(65535)
    expect(url).toBe(`http://127.0.0.1:${port}/mcp`)
  })

  it('the returned port is the one the server actually listens on', async () => {
    const session = makeTestSession()
    const toolset = makeEmptyToolset()
    const srv = new ChanakayMCPServer(toolset, session)
    const { port, url } = await srv.start()

    // Verify the port is reachable (server is actually listening there)
    // `url` already includes `/mcp`.
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', params: {}, id: 1 }),
    })
    await srv.stop()

    // A valid MCP response (not ECONNREFUSED) confirms the port is correct
    expect(res.status).toBeLessThan(600)
    expect(port).toBeGreaterThan(0)
  })
})

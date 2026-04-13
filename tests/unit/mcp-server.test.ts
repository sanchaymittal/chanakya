import { describe, it, expect, vi } from 'vitest'
import { ChanakayMCPServer } from '../../src/runtime/mcp-server'
import { ToolSet } from '../../src/runtime/tool-set'
import { Session } from '../../src/runtime/session'
import http from 'http'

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

    // Send a 2 MB body
    const body = JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', params: {}, id: 1 })
    const oversized = 'x'.repeat(2 * 1024 * 1024)
    const res = await fetch(`${url}/mcp`, {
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

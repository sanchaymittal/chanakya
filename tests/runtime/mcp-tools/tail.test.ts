import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { tailTool } from '../../../src/runtime/mcp-tools/tail'
import { ChanakayaStdioServer } from '../../../src/runtime/chanakaya-stdio-server'

describe('tail MCP tool', () => {
  let server: ChanakayaStdioServer
  let tmpRoot: string
  const events = [
    { id: 1, ts: 1000, type: 'agent_started', payload: { agent: 'gemini' } },
    { id: 2, ts: 1100, type: 'tool_call', payload: { tool: 'Read', input: { path: 'a.ts' } } },
    { id: 3, ts: 1200, type: 'tool_result', payload: { ok: true } },
    { id: 4, ts: 1300, type: 'task_complete', payload: { summary: 'done' } },
  ]

  beforeEach(() => {
    server = new ChanakayaStdioServer()
    tmpRoot = mkdtempSync(join(tmpdir(), 'chanakya-tail-'))
    process.env.CHANAKYA_HOME = tmpRoot
    const eventsDir = join(tmpRoot, 'events')
    mkdirSync(eventsDir, { recursive: true })
    writeFileSync(join(eventsDir, 'r1.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n')
  })

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true })
    delete process.env.CHANAKYA_HOME
  })

  it('exposes def with name=tail', () => {
    expect(tailTool.def.name).toBe('tail')
    expect(tailTool.def.inputSchema.required).toEqual(['runId'])
  })

  it('returns all events with since=0', async () => {
    const handler = tailTool.makeHandler(server)
    const result = JSON.parse(await handler({ runId: 'r1', since: 0 }))
    expect(result.events).toHaveLength(4)
    expect(result.events[0].type).toBe('agent_started')
    expect(result.nextCursor).toBe(4)
  })

  it('returns only events after cursor', async () => {
    const handler = tailTool.makeHandler(server)
    const result = JSON.parse(await handler({ runId: 'r1', since: 2 }))
    expect(result.events).toHaveLength(2)
    expect(result.events[0].type).toBe('tool_result')
    expect(result.nextCursor).toBe(4)
  })

  it('flags terminalReached=true when task_complete present', async () => {
    const handler = tailTool.makeHandler(server)
    const result = JSON.parse(await handler({ runId: 'r1' }))
    expect(result.terminalReached).toBe(true)
  })

  it('flags terminalReached=false when no terminal event', async () => {
    writeFileSync(join(tmpRoot, 'events', 'r2.jsonl'), JSON.stringify({ id: 1, ts: 100, type: 'agent_started' }) + '\n')
    const handler = tailTool.makeHandler(server)
    const result = JSON.parse(await handler({ runId: 'r2' }))
    expect(result.terminalReached).toBe(false)
  })

  it('respects limit', async () => {
    const handler = tailTool.makeHandler(server)
    const result = JSON.parse(await handler({ runId: 'r1', since: 0, limit: 2 }))
    expect(result.events).toHaveLength(2)
    expect(result.nextCursor).toBe(2)
  })

  it('returns empty events when no JSONL file', async () => {
    const handler = tailTool.makeHandler(server)
    const result = JSON.parse(await handler({ runId: 'unknown' }))
    expect(result.events).toEqual([])
    expect(result.nextCursor).toBe(0)
    expect(result.terminalReached).toBe(false)
  })

  it('rejects empty runId', async () => {
    const handler = tailTool.makeHandler(server)
    const result = JSON.parse(await handler({ runId: '' }))
    expect(result.status).toBe('failure')
  })
})

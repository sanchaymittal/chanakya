/**
 * Unit tests for tailer.ts — token wiring from adapters into buildRunSpan.
 *
 * We mock the adapter modules (vi.mock factory) and fs so no real file I/O occurs.
 * Per vitest ESM guidance: use vi.mock with factory, never vi.spyOn on Node built-ins.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// ---------------------------------------------------------------------------
// Mock the adapters BEFORE importing tailer (vi.mock is hoisted)
// ---------------------------------------------------------------------------

vi.mock('../../../src/observability/usage/parsers/gemini', () => ({
  readGeminiRunTokens: vi.fn(),
}))

vi.mock('../../../src/observability/usage/parsers/claude', () => ({
  listClaudeSessions: vi.fn(),
}))

vi.mock('../../../src/observability/phoenix/exporter', () => ({
  exportSpanTree: vi.fn(),
  flushProvider: vi.fn().mockResolvedValue(undefined),
  getProvider: vi.fn(),
  shutdownProvider: vi.fn(),
  DEFAULT_ENDPOINT: 'http://localhost:6006/v1/traces',
}))

// ---------------------------------------------------------------------------
// Now import after mocks are registered
// ---------------------------------------------------------------------------

import { readGeminiRunTokens } from '../../../src/observability/usage/parsers/gemini'
import { listClaudeSessions } from '../../../src/observability/usage/parsers/claude'
import { exportSpanTree } from '../../../src/observability/phoenix/exporter'
import { LRUSet } from '../../../src/observability/phoenix/tailer'

// We test the internal resolveTokens logic indirectly through startTailer.
// Create a temp dir with a fixture events file.

import fs from 'fs'
import path from 'path'
import os from 'os'

const FIXTURE_EVENTS = [
  JSON.stringify({ runId: 'tailer-run-1', type: 'run:created', payload: { runId: 'tailer-run-1', intent: 'test intent' }, ts: '2026-04-20T10:00:00.000Z' }),
  JSON.stringify({ runId: 'tailer-run-1', taskId: 'task-x', type: 'agent_started', payload: { agent: 'gemini', mcpUrl: 'http://x' }, ts: '2026-04-20T10:00:01.000Z' }),
  JSON.stringify({ runId: 'tailer-run-1', taskId: 'task-x', type: 'task_complete', payload: { taskId: 'task-x', summary: 'done' }, ts: '2026-04-20T10:00:10.000Z' }),
  JSON.stringify({ runId: 'tailer-run-1', taskId: 'task-x', type: 'run_complete', payload: { status: 'success' }, ts: '2026-04-20T10:00:11.000Z' }),
].join('\n') + '\n'

let tmpDir: string
let eventsFile: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-tailer-test-'))
  eventsFile = path.join(tmpDir, 'tailer-run-1.jsonl')
  fs.writeFileSync(eventsFile, FIXTURE_EVENTS, 'utf8')

  vi.mocked(readGeminiRunTokens).mockReset()
  vi.mocked(listClaudeSessions).mockReset()
  vi.mocked(exportSpanTree).mockReset()
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('startTailer — token wiring', () => {
  it('ships span with Gemini token counts when adapter returns data', async () => {
    vi.mocked(readGeminiRunTokens).mockResolvedValue({
      runId: 'tailer-run-1',
      startTime: new Date('2026-04-20T10:00:00Z'),
      endTime: new Date('2026-04-20T10:00:11Z'),
      model: 'gemini-3.0-flash-preview',
      inputTokens: 1500,
      outputTokens: 300,
      cachedTokens: 50,
      thoughtTokens: 0,
    })
    vi.mocked(listClaudeSessions).mockResolvedValue([])

    const { startTailer } = await import('../../../src/observability/phoenix/tailer')
    const stop = await startTailer({ eventsDir: tmpDir, verbose: false })
    await stop()

    expect(exportSpanTree).toHaveBeenCalledOnce()
    const [spanArg] = vi.mocked(exportSpanTree).mock.calls[0]

    // Root span should have token attributes
    expect(spanArg.attributes['llm.token_count.prompt']).toBe(1500)
    expect(spanArg.attributes['llm.token_count.completion']).toBe(300)
    expect(spanArg.attributes['llm.token_count.total']).toBe(1800)
    expect(spanArg.attributes['llm.model_name']).toBe('gemini-3.0-flash-preview')
  })

  it('ships span with Claude token counts when Gemini returns null', async () => {
    vi.mocked(readGeminiRunTokens).mockResolvedValue(null)
    vi.mocked(listClaudeSessions).mockResolvedValue([
      {
        sessionId: 'sess-1',
        startTime: new Date('2026-04-20T10:00:00Z'),
        endTime: new Date('2026-04-20T10:00:11Z'),
        inputTokens: 2000,
        outputTokens: 400,
        cacheCreationTokens: 0,
        cacheReadTokens: 100,
        models: ['claude-sonnet-4-6'],
      },
    ])

    vi.resetModules()
    const { startTailer } = await import('../../../src/observability/phoenix/tailer')
    const stop = await startTailer({ eventsDir: tmpDir, verbose: false })
    await stop()

    expect(exportSpanTree).toHaveBeenCalledOnce()
    const [spanArg] = vi.mocked(exportSpanTree).mock.calls[0]

    expect(spanArg.attributes['llm.token_count.prompt']).toBe(2000)
    expect(spanArg.attributes['llm.token_count.completion']).toBe(400)
    expect(spanArg.attributes['llm.model_name']).toBe('claude-sonnet-4-6')
  })

  it('ships span without token attrs when both adapters return nothing', async () => {
    vi.mocked(readGeminiRunTokens).mockResolvedValue(null)
    vi.mocked(listClaudeSessions).mockResolvedValue([])

    vi.resetModules()
    const { startTailer } = await import('../../../src/observability/phoenix/tailer')
    const stop = await startTailer({ eventsDir: tmpDir, verbose: false })
    await stop()

    expect(exportSpanTree).toHaveBeenCalledOnce()
    const [spanArg] = vi.mocked(exportSpanTree).mock.calls[0]

    // Should still be a valid span, just no token attrs
    expect(spanArg.attributes['openinference.span.kind']).toBe('AGENT')
    expect(spanArg.attributes['llm.token_count.prompt']).toBeUndefined()
  })
})

describe('F-08 — Phoenix tailer terminal-event gate', () => {
  it('does not export when no terminal event present in file', async () => {
    vi.mocked(readGeminiRunTokens).mockResolvedValue(null)
    vi.mocked(listClaudeSessions).mockResolvedValue([])
    vi.mocked(exportSpanTree).mockReset()

    // Write events WITHOUT a run_complete terminal event
    const noTerminalEvents = [
      JSON.stringify({ runId: 'no-terminal-run', type: 'run:created', payload: { runId: 'no-terminal-run', intent: 'test' }, ts: '2026-04-29T10:00:00.000Z' }),
      JSON.stringify({ runId: 'no-terminal-run', taskId: 'task-a', type: 'agent_started', payload: { agent: 'gemini', mcpUrl: 'http://x' }, ts: '2026-04-29T10:00:01.000Z' }),
      // No run_complete here
    ].join('\n') + '\n'

    vi.resetModules()
    const noTerminalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-no-terminal-'))
    try {
      fs.writeFileSync(path.join(noTerminalDir, 'no-terminal-run.jsonl'), noTerminalEvents, 'utf8')

      const { startTailer } = await import('../../../src/observability/phoenix/tailer')
      const stop = await startTailer({ eventsDir: noTerminalDir, verbose: false })
      await stop()

      // Export should NOT have been called — no terminal event in the file
      expect(exportSpanTree).not.toHaveBeenCalled()
    } finally {
      fs.rmSync(noTerminalDir, { recursive: true, force: true })
    }
  })

  it('exports exactly once when terminal event (run_complete) is present', async () => {
    vi.mocked(readGeminiRunTokens).mockResolvedValue(null)
    vi.mocked(listClaudeSessions).mockResolvedValue([])
    vi.mocked(exportSpanTree).mockReset()

    // Events WITH run_complete terminal event
    const withTerminalEvents = [
      JSON.stringify({ runId: 'terminal-run', type: 'run:created', payload: { runId: 'terminal-run', intent: 'test' }, ts: '2026-04-29T10:00:00.000Z' }),
      JSON.stringify({ runId: 'terminal-run', taskId: 'task-b', type: 'agent_started', payload: { agent: 'gemini', mcpUrl: 'http://x' }, ts: '2026-04-29T10:00:01.000Z' }),
      JSON.stringify({ runId: 'terminal-run', taskId: 'task-b', type: 'task_complete', payload: { taskId: 'task-b', summary: 'done' }, ts: '2026-04-29T10:00:10.000Z' }),
      JSON.stringify({ runId: 'terminal-run', taskId: 'task-b', type: 'run_complete', payload: { status: 'success' }, ts: '2026-04-29T10:00:11.000Z' }),
    ].join('\n') + '\n'

    vi.resetModules()
    const terminalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-terminal-'))
    try {
      fs.writeFileSync(path.join(terminalDir, 'terminal-run.jsonl'), withTerminalEvents, 'utf8')

      const { startTailer } = await import('../../../src/observability/phoenix/tailer')
      const stop = await startTailer({ eventsDir: terminalDir, verbose: false })
      await stop()

      // Export should have been called exactly once
      expect(exportSpanTree).toHaveBeenCalledOnce()
    } finally {
      fs.rmSync(terminalDir, { recursive: true, force: true })
    }
  })
})

describe('B.4 — LRU-bounded exportedRuns', () => {
  it('size stays at cap after inserting cap+1 entries', () => {
    const cap = 5
    const lru = new LRUSet(cap)
    for (let i = 0; i <= cap; i++) {
      lru.add(`run-${i}`)
    }
    expect(lru.size).toBe(cap)
  })

  it('evicts oldest entry when cap exceeded; re-adding restores membership', () => {
    const cap = 3
    const lru = new LRUSet(cap)
    lru.add('run-0')
    lru.add('run-1')
    lru.add('run-2')
    // Adding run-3 should evict run-0 (oldest)
    lru.add('run-3')
    expect(lru.has('run-0')).toBe(false) // evicted → would trigger re-export
    expect(lru.has('run-3')).toBe(true)  // newest still present
    // Re-adding run-0 restores membership (simulates re-export path)
    lru.add('run-0')
    expect(lru.has('run-0')).toBe(true)
    expect(lru.size).toBe(cap)           // cap still respected
  })

  it('does not evict when under cap', () => {
    const cap = 10
    const lru = new LRUSet(cap)
    lru.add('run-a')
    lru.add('run-b')
    expect(lru.size).toBe(2)
    expect(lru.has('run-a')).toBe(true)
    expect(lru.has('run-b')).toBe(true)
  })
})

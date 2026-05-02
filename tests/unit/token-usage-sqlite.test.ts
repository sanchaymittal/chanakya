import { describe, it, expect, afterAll } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import {
  createRun,
  insertTokenUsage,
  getRunTokenSummary,
  getRunTokenDetail,
  closeDb,
} from '../../src/memory/sqlite'

describe('token_usage SQLite', () => {
  const runId = uuidv4()
  const taskId = uuidv4()

  afterAll(() => {
    closeDb()
  })

  it('insertTokenUsage persists to SQLite', () => {
    createRun(runId, 'test intent')
    insertTokenUsage(runId, taskId, 'subagent:gemini', {
      input_tokens: 1000,
      output_tokens: 500,
      cached_tokens: 100,
    })
    const rows = getRunTokenDetail(runId)
    expect(rows).toHaveLength(1)
    expect(rows[0].input_tokens).toBe(1000)
    expect(rows[0].output_tokens).toBe(500)
    expect(rows[0].cached_tokens).toBe(100)
    expect(rows[0].source).toBe('subagent:gemini')
  })

  it('getRunTokenSummary aggregates multiple sources', () => {
    const runId3 = uuidv4()
    createRun(runId3, 'multi-source test')
    insertTokenUsage(runId3, uuidv4(), 'subagent:gemini', { input_tokens: 1000, output_tokens: 400, cached_tokens: 50 })
    insertTokenUsage(runId3, uuidv4(), 'subagent:claude', { input_tokens: 2000, output_tokens: 800, cached_tokens: 150 })
    insertTokenUsage(runId3, uuidv4(), 'subagent:gemini', { input_tokens: 500, output_tokens: 200, cached_tokens: 25 })

    const summary = getRunTokenSummary(runId3)
    expect(summary).not.toBeNull()
    expect(summary!.input_tokens).toBe(3500)
    expect(summary!.output_tokens).toBe(1400)
    expect(summary!.cached_tokens).toBe(225)
    expect(summary!.by_source).toHaveLength(2)
    
    const gemini = summary!.by_source.find(s => s.source === 'subagent:gemini')
    expect(gemini!.input_tokens).toBe(1500)
    expect(gemini!.count).toBe(2)

    const claude = summary!.by_source.find(s => s.source === 'subagent:claude')
    expect(claude!.input_tokens).toBe(2000)
    expect(claude!.count).toBe(1)
  })

  it('getRunTokenSummary returns null for run with no token rows', () => {
    const emptyRun = uuidv4()
    createRun(emptyRun, 'no tokens')
    const summary = getRunTokenSummary(emptyRun)
    expect(summary).toBeNull()
  })

  it('getRunTokenDetail returns rows ordered by timestamp', async () => {
    const runId4 = uuidv4()
    createRun(runId4, 'ordered test')
    insertTokenUsage(runId4, uuidv4(), 'first', { input_tokens: 100, output_tokens: 50, cached_tokens: 0 })
    // wait a bit to ensure different timestamps if granularity is low (sqlite ts is ISO string)
    await new Promise(r => setTimeout(r, 10))
    insertTokenUsage(runId4, uuidv4(), 'second', { input_tokens: 200, output_tokens: 100, cached_tokens: 0 })
    
    const rows = getRunTokenDetail(runId4)
    expect(rows).toHaveLength(2)
    expect(rows[0].source).toBe('first')
    expect(rows[1].source).toBe('second')
  })
})

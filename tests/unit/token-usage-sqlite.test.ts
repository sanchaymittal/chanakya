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

  it('insertTokenUsage stores a row', () => {
    createRun(runId, 'test intent')
    insertTokenUsage(runId, taskId, 'subagent:gemini', {
      input_tokens: 1000,
      output_tokens: 500,
      cached_tokens: 100,
    })
    const rows = getRunTokenDetail(runId)
    expect(rows).toHaveLength(1)
    expect(rows[0].run_id).toBe(runId)
    expect(rows[0].task_id).toBe(taskId)
    expect(rows[0].source).toBe('subagent:gemini')
    expect(rows[0].input_tokens).toBe(1000)
    expect(rows[0].output_tokens).toBe(500)
    expect(rows[0].cached_tokens).toBe(100)
  })

  it('insertTokenUsage allows null task_id (harness row)', () => {
    const runId2 = uuidv4()
    createRun(runId2, 'harness test')
    insertTokenUsage(runId2, null, 'harness', {
      input_tokens: 2000,
      output_tokens: 800,
      cached_tokens: 0,
    })
    const rows = getRunTokenDetail(runId2)
    expect(rows).toHaveLength(1)
    expect(rows[0].task_id).toBeNull()
    expect(rows[0].source).toBe('harness')
  })

  it('getRunTokenSummary aggregates correctly across sources', () => {
    const runId3 = uuidv4()
    createRun(runId3, 'multi-source test')
    insertTokenUsage(runId3, uuidv4(), 'subagent:gemini', { input_tokens: 1000, output_tokens: 400, cached_tokens: 50 })
    insertTokenUsage(runId3, uuidv4(), 'subagent:gemini', { input_tokens: 800, output_tokens: 300, cached_tokens: 30 })
    insertTokenUsage(runId3, null, 'harness', { input_tokens: 500, output_tokens: 200, cached_tokens: 0 })

    const summary = getRunTokenSummary(runId3)
    expect(summary).not.toBeNull()
    expect(summary!.input_tokens).toBe(2300)
    expect(summary!.output_tokens).toBe(900)
    expect(summary!.cached_tokens).toBe(80)
    expect(summary!.by_source).toHaveLength(2)
    const geminiRow = summary!.by_source.find(r => r.source === 'subagent:gemini')
    expect(geminiRow!.count).toBe(2)
    expect(geminiRow!.input_tokens).toBe(1800)
  })

  it('getRunTokenSummary returns null for run with no token rows', () => {
    const emptyRun = uuidv4()
    createRun(emptyRun, 'no tokens')
    const summary = getRunTokenSummary(emptyRun)
    expect(summary).toBeNull()
  })

  it('getRunTokenDetail returns rows in insertion order', () => {
    const runId4 = uuidv4()
    createRun(runId4, 'ordered test')
    insertTokenUsage(runId4, uuidv4(), 'subagent:gemini', { input_tokens: 100, output_tokens: 50, cached_tokens: 0 })
    insertTokenUsage(runId4, null, 'harness', { input_tokens: 200, output_tokens: 80, cached_tokens: 0 })
    const rows = getRunTokenDetail(runId4)
    expect(rows).toHaveLength(2)
    expect(rows[0].id).toBeLessThan(rows[1].id)
    expect(rows[0].source).toBe('subagent:gemini')
    expect(rows[1].source).toBe('harness')
  })
})

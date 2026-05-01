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

  it('insertTokenUsage is a no-op (W3.3 DERIVE-ON-READ)', () => {
    createRun(runId, 'test intent')
    insertTokenUsage(runId, taskId, 'subagent:gemini', {
      input_tokens: 1000,
      output_tokens: 500,
      cached_tokens: 100,
    })
    const rows = getRunTokenDetail(runId)
    // W3.3: should be empty as we no longer persist to SQLite
    expect(rows).toHaveLength(0)
  })

  it('getRunTokenSummary returns null (W3.3 DERIVE-ON-READ)', () => {
    const runId3 = uuidv4()
    createRun(runId3, 'multi-source test')
    insertTokenUsage(runId3, uuidv4(), 'subagent:gemini', { input_tokens: 1000, output_tokens: 400, cached_tokens: 50 })

    const summary = getRunTokenSummary(runId3)
    // W3.3: neutered
    expect(summary).toBeNull()
  })

  it('getRunTokenSummary returns null for run with no token rows', () => {
    const emptyRun = uuidv4()
    createRun(emptyRun, 'no tokens')
    const summary = getRunTokenSummary(emptyRun)
    expect(summary).toBeNull()
  })

  it('getRunTokenDetail returns empty array (W3.3 DERIVE-ON-READ)', () => {
    const runId4 = uuidv4()
    createRun(runId4, 'ordered test')
    insertTokenUsage(runId4, uuidv4(), 'subagent:gemini', { input_tokens: 100, output_tokens: 50, cached_tokens: 0 })
    const rows = getRunTokenDetail(runId4)
    expect(rows).toHaveLength(0)
  })
})

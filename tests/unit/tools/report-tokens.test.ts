import { describe, it, expect, afterAll } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import { makeReportTokens } from '../../../src/tools/report-tokens'
import { createRun, getRunTokenDetail, closeDb } from '../../../src/memory/sqlite'

describe('makeReportTokens tool', () => {
  const runId = uuidv4()

  afterAll(() => {
    closeDb()
  })

  it('makeReportTokens persists tokens to SQLite', async () => {
    createRun(runId, 'test run')
    const tool = makeReportTokens(runId)

    const result = await tool(
      { input_tokens: 5000, output_tokens: 1200, cached_tokens: 300 },
      { sandboxRoot: '/tmp', session: {} as never }
    )

    expect(JSON.parse(result)).toEqual({ ok: true })

    const rows = getRunTokenDetail(runId)
    expect(rows).toHaveLength(1)
    expect(rows[0].input_tokens).toBe(5000)
    expect(rows[0].output_tokens).toBe(1200)
    expect(rows[0].cached_tokens).toBe(300)
    expect(rows[0].source).toBe('harness')
  })

  it('inserts multiple rows when called multiple times', async () => {
    const runId2 = uuidv4()
    createRun(runId2, 'test run 2')
    const tool = makeReportTokens(runId2)

    await tool(
      { input_tokens: 100, output_tokens: 50 },
      { sandboxRoot: '/tmp', session: {} as never }
    )
    await tool(
      { input_tokens: 200, output_tokens: 100 },
      { sandboxRoot: '/tmp', session: {} as never }
    )

    const rows = getRunTokenDetail(runId2)
    expect(rows).toHaveLength(2)
    expect(rows[0].input_tokens).toBe(100)
    expect(rows[1].input_tokens).toBe(200)
  })
})

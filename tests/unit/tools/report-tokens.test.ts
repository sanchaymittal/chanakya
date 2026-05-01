import { describe, it, expect, afterAll } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import { makeReportTokens } from '../../../src/tools/report-tokens'
import { createRun, getRunTokenDetail, closeDb } from '../../../src/memory/sqlite'

describe('makeReportTokens tool', () => {
  const runId = uuidv4()

  afterAll(() => {
    closeDb()
  })

  it('makeReportTokens is a no-op for SQLite (W3.3: DERIVE-ON-READ)', async () => {
    createRun(runId, 'test run')
    const tool = makeReportTokens(runId)

    const result = await tool(
      { input_tokens: 5000, output_tokens: 1200, cached_tokens: 300 },
      { sandboxRoot: '/tmp', session: {} as never }
    )

    expect(JSON.parse(result)).toEqual({ ok: true })

    const rows = getRunTokenDetail(runId)
    // W3.3: should be empty as we no longer persist to SQLite
    expect(rows).toHaveLength(0)
  })

  it('does not insert rows even when multiple calls (W3.3: DERIVE-ON-READ)', async () => {
    const runId2 = uuidv4()
    createRun(runId2, 'test run 2')
    const tool = makeReportTokens(runId2)

    await tool(
      { input_tokens: 100, output_tokens: 50 },
      { sandboxRoot: '/tmp', session: {} as never }
    )

    const rows = getRunTokenDetail(runId2)
    expect(rows).toHaveLength(0)
  })
})

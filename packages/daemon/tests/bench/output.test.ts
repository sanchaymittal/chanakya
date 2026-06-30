import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultRoutingTablePath, writeBenchOutputs } from '../../src/bench/output.js'
import type { BenchRow, RoutingTable } from '../../src/bench/types.js'

function row(over: Partial<BenchRow> = {}): BenchRow {
  return {
    taskId: 'edit-localized-file-write',
    class: 'edit-localized',
    adapter: 'mock',
    effort: 'low',
    solved: false,
    ceiling: 0,
    burn: { wallMs: 1, costActualUsd: 0, costNormalizedUsd: 0 },
    billing: 'api',
    issue: 'verify.sh exited with status 1',
    ...over,
  }
}

const table: RoutingTable = {
  generatedAt: '2026-06-27T00:00:00.000Z',
  byClass: {
    'edit-localized': [{ adapter: 'mock', effort: 'low', solveRate: 0, medianWallMs: 1, ceiling: 0, billing: 'api', n: 1 }],
    'multi-file-feature': [],
    'investigate-readonly': [],
    'review-findings': [],
    'terminal-ops': [],
  },
}

describe('bench output writer', () => {
  let tmp: string

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'cnk-bench-output-'))
  })

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  it('writes rows.jsonl and routing-table.json when an output directory is provided', () => {
    const paths = writeBenchOutputs({ rows: [row()], routingTable: table, outDir: tmp })

    expect(paths).toEqual({
      rowsPath: join(tmp, 'rows.jsonl'),
      routingTablePath: join(tmp, 'routing-table.json'),
    })
    expect(readFileSync(join(tmp, 'rows.jsonl'), 'utf8')).toBe(`${JSON.stringify(row())}\n`)
    expect(JSON.parse(readFileSync(join(tmp, 'routing-table.json'), 'utf8'))).toEqual(table)
  })

  it('uses CNK_HOME for the default routing-table path', () => {
    const prev = process.env.CNK_HOME
    process.env.CNK_HOME = tmp
    try {
      expect(defaultRoutingTablePath()).toBe(join(tmp, 'bench', 'routing-table.json'))
    } finally {
      if (prev === undefined) delete process.env.CNK_HOME
      else process.env.CNK_HOME = prev
    }
  })
})

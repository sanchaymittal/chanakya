/**
 * Tests for the analyzer + run_reviews sqlite functions.
 *
 * Covers persistence semantics (upsert, judge-fields preserved across re-analysis,
 * list ordering). The LLM judge itself is NOT exercised here — it makes a network
 * call and is opt-in. Use `chanakya analysis <runId> --judge` end-to-end for that.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  closeDb,
  getRunReview,
  listRunReviews,
  updateRunReviewJudge,
} from '../../../src/memory/sqlite'
import { analyzeRun, readReview } from '../../../src/observability/analysis/analyzer'

let tmpEventsDir: string

function copyFixture(name: string, runId: string): void {
  const src = path.join(__dirname, '../../fixtures/events', name)
  const dst = path.join(tmpEventsDir, `${runId}.jsonl`)
  fs.copyFileSync(src, dst)
}

beforeEach(() => {
  process.env.CHANAKYA_DB_PATH = ':memory:'
  tmpEventsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-analyzer-'))
  process.env.CHANAKYA_EVENTS_DIR = tmpEventsDir
})

afterEach(() => {
  closeDb()
  delete process.env.CHANAKYA_DB_PATH
  delete process.env.CHANAKYA_EVENTS_DIR
  if (tmpEventsDir && fs.existsSync(tmpEventsDir)) {
    fs.rmSync(tmpEventsDir, { recursive: true, force: true })
  }
})

describe('analyzeRun — deterministic metrics persistence', () => {
  it('persists a row with metrics_json for a complete run; no judge fields', async () => {
    copyFixture('complete-run.jsonl', 'run-1')
    const result = await analyzeRun('run-1')

    expect(result.metrics.taskOutcome).toBe('complete')
    expect(result.judge).toBeUndefined()

    const row = getRunReview('run-1')
    expect(row).toBeDefined()
    expect(row!.run_id).toBe('run-1')
    expect(row!.judge_verdict).toBeNull()
    expect(row!.judge_score).toBeNull()
    expect(row!.judge_model).toBeNull()
    expect(row!.judged_at).toBeNull()

    const persisted = JSON.parse(row!.metrics_json)
    expect(persisted.taskOutcome).toBe('complete')
    expect(persisted.toolCalls).toBe(2)
  })

  it('throws a clear error when the events file is missing', async () => {
    await expect(analyzeRun('does-not-exist')).rejects.toThrow(/Run not found/)
  })

  it('upsert preserves judge fields on re-analysis', async () => {
    copyFixture('complete-run.jsonl', 'run-2')
    await analyzeRun('run-2')

    // Simulate a prior LLM-judge call having populated the verdict columns
    updateRunReviewJudge('run-2', 'pass', 0.9, 'looks good', 'claude-haiku-4-5')

    // Re-analyze (e.g. because the events file grew). Metrics should refresh
    // but the judge verdict from before must still be present.
    await analyzeRun('run-2')

    const row = getRunReview('run-2')
    expect(row!.judge_verdict).toBe('pass')
    expect(row!.judge_score).toBeCloseTo(0.9)
    expect(row!.judge_reasoning).toBe('looks good')
    expect(row!.judge_model).toBe('claude-haiku-4-5')
    expect(row!.judged_at).not.toBeNull()
  })
})

describe('listRunReviews', () => {
  it('returns reviews newest-first and respects the limit', async () => {
    copyFixture('complete-run.jsonl', 'run-a')
    copyFixture('failed-run.jsonl', 'run-b')
    copyFixture('no-usage-run.jsonl', 'run-c')

    await analyzeRun('run-a')
    // Force monotonic updated_at by sleeping 10ms between writes; SQLite
    // stores ISO timestamps with millisecond precision.
    await new Promise(r => setTimeout(r, 10))
    await analyzeRun('run-b')
    await new Promise(r => setTimeout(r, 10))
    await analyzeRun('run-c')

    const rows = listRunReviews(2)
    expect(rows).toHaveLength(2)
    expect(rows[0].run_id).toBe('run-c')
    expect(rows[1].run_id).toBe('run-b')
  })
})

describe('readReview', () => {
  it('returns undefined for a run that has not been analyzed', () => {
    expect(readReview('never-analyzed')).toBeUndefined()
  })
})

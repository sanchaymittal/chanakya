/**
 * Analyzer — reads a run's event JSONL, computes deterministic quality metrics,
 * persists them as a row in `run_reviews`, and optionally invokes the LLM judge.
 *
 * Pure-ish: filesystem read + sqlite write only. Judge invocation is delegated
 * to ./judge so this module stays independent of the Anthropic SDK.
 */

import fs from 'fs'
import path from 'path'
import { computeQualityMetrics } from '../phoenix'
import type { ChanakayaEvent, QualityMetrics } from '../phoenix'
import {
  upsertRunReviewMetrics,
  updateRunReviewJudge,
  getRunReview,
  type RunReviewRow,
} from '../../memory/sqlite'
import { runJudge, type JudgeResult } from './judge'

function eventsDir(): string {
  return process.env.CHANAKYA_EVENTS_DIR ?? path.resolve('.chanakya/events')
}

function readEvents(file: string): ChanakayaEvent[] {
  const contents = fs.readFileSync(file, 'utf8')
  return contents
    .split('\n')
    .filter(Boolean)
    .map(line => {
      try {
        return JSON.parse(line) as ChanakayaEvent
      } catch {
        return undefined
      }
    })
    .filter((e): e is ChanakayaEvent => e !== undefined)
}

export interface AnalyzeOptions {
  /** When true, additionally invoke the LLM judge. Default false. */
  judge?: boolean
}

export interface AnalysisResult {
  runId: string
  metrics: QualityMetrics
  judge?: JudgeResult
}

/**
 * Analyze a single run. Always computes + persists deterministic metrics.
 * When `opts.judge` is true, also invokes the LLM judge and persists its verdict.
 *
 * Throws when the run's events file is missing — the caller (CLI) should
 * surface a clear error.
 */
export async function analyzeRun(runId: string, opts: AnalyzeOptions = {}): Promise<AnalysisResult> {
  const file = path.join(eventsDir(), `${runId}.jsonl`)
  if (!fs.existsSync(file)) {
    throw new Error(`Run not found: ${runId} (no events file at ${file})`)
  }

  const events = readEvents(file)
  const metrics = computeQualityMetrics(events)
  upsertRunReviewMetrics(runId, JSON.stringify(metrics))

  let judge: JudgeResult | undefined
  if (opts.judge) {
    judge = await runJudge(runId, events, metrics)
    updateRunReviewJudge(runId, judge.verdict, judge.score, judge.reasoning, judge.model)
  }

  return { runId, metrics, judge }
}

/**
 * Read a previously persisted review without recomputing or re-judging.
 * Returns undefined if no review exists for the runId.
 */
export function readReview(runId: string): RunReviewRow | undefined {
  return getRunReview(runId)
}

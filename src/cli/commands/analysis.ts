/**
 * chanakya analysis — derive quality metrics, persist to SQLite, optionally
 * run the LLM judge.
 *
 * Subcommands:
 *   chanakya analysis <run-id>            Compute metrics, persist, print JSON
 *   chanakya analysis <run-id> --judge    Also call the LLM judge
 *   chanakya analysis list [--last N]     Print persisted reviews (newest first)
 */

import chalk from 'chalk'
import { Command } from 'commander'
import { analyzeRun, readReview } from '../../observability/analysis/analyzer'
import { listRunReviews } from '../../observability/events-jsonl'
import type { RunReviewRow } from '../../memory/sqlite'

function rowToJson(row: RunReviewRow): Record<string, unknown> {
  let metrics: unknown
  try {
    metrics = JSON.parse(row.metrics_json)
  } catch {
    metrics = null
  }
  return {
    runId: row.run_id,
    metrics,
    judge: row.judge_verdict
      ? {
          verdict: row.judge_verdict,
          score: row.judge_score,
          reasoning: row.judge_reasoning,
          model: row.judge_model,
          judgedAt: row.judged_at,
        }
      : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function runAnalysis(runId: string, opts: { judge?: boolean }): Promise<void> {
  try {
    const result = await analyzeRun(runId, { judge: opts.judge })
    // Re-read the persisted row so the printed payload exactly matches what's in SQLite
    const row = readReview(runId)
    if (row) {
      console.log(JSON.stringify(rowToJson(row), null, 2))
    } else {
      console.log(JSON.stringify(result, null, 2))
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(chalk.red(msg))
    process.exit(1)
  }
}

function listAnalyses(opts: { last?: string }): void {
  const limit = opts.last ? Math.max(1, parseInt(opts.last, 10) || 20) : 20
  const rows = listRunReviews(limit)
  if (rows.length === 0) {
    console.log(chalk.dim('No analyses yet — run `chanakya analysis <runId>` to create one.'))
    return
  }
  const out = rows.map(rowToJson)
  console.log(JSON.stringify(out, null, 2))
}

export function registerAnalysis(program: Command): void {
  const cmd = program
    .command('analysis')
    .description('Derive run quality metrics; persist to SQLite; optional LLM judge')

  cmd
    .command('list')
    .description('List recent run analyses (newest first)')
    .option('--last <n>', 'How many analyses to return (default 20)')
    .action((opts: { last?: string }) => listAnalyses(opts))

  // Default subcommand: `chanakya analysis <runId> [--judge]`
  cmd
    .argument('[runId]', 'Run id to analyze')
    .option('--judge', 'Also invoke the LLM judge (requires ANTHROPIC_API_KEY)', false)
    .action(async (runId: string | undefined, opts: { judge?: boolean }) => {
      if (!runId) {
        cmd.help()
        return
      }
      await runAnalysis(runId, opts)
    })
}

import { Command } from 'commander'
import { aggregateUsage, aggregateByPeriod } from '../../observability/usage/run-aggregator'
import { formatCost, formatTokens, formatDuration } from '../../observability/usage/format'
import type { ChanakyaRunUsage } from '../../observability/usage/run-aggregator'

interface UsageOpts {
  since?: string
  json?: boolean
  last: string
  period?: string
  live?: boolean
}

export type UsageMode = 'json' | 'text' | 'tui'

/**
 * Pure helper: determines which output mode to use.
 * Extracted for unit-testability — no side-effects.
 *
 * Priority:
 *  1. --json  → 'json'
 *  2. --last explicitly set by user OR not interactive → 'text'
 *  3. default → 'tui'
 */
export function chooseUsageMode(
  opts: { json?: boolean; live?: boolean },
  lastExplicit: boolean,
  interactive: boolean,
): UsageMode {
  if (opts.json) return 'json'
  if (opts.live) return 'tui'
  if (lastExplicit || !interactive) return 'text'
  return 'tui'
}

function renderTextSummary(runs: ChanakyaRunUsage[]): void {
  if (runs.length === 0) {
    console.log('No runs found. Run `chanakya run "your intent"` to get started.')
    return
  }

  console.log('Chanakya Usage — Multi-Agent Run Summary')
  console.log('══════════════════════════════════════════')

  for (const run of runs) {
    const dur = run.endedAt
      ? formatDuration(new Date(run.endedAt).getTime() - new Date(run.startedAt).getTime())
      : '...'
    const date = run.startedAt.slice(0, 10)
    const intent = run.intent.length > 60 ? run.intent.slice(0, 59) + '…' : run.intent

    console.log(`\nrun ${run.runId.slice(0, 8)}  ${date}  [${run.state}]  ${formatCost(run.totalCostUSD)}  ${dur}`)
    console.log(`  intent: ${intent}`)

    if (run.attempts.length === 0) {
      console.log('  (no agent attempts recorded)')
    } else {
      for (const a of run.attempts) {
        const outcomeMap: Record<string, string> = {
          task_complete: 'ok',
          task_failed: 'fail',
          salvage_skipped: 'skip',
          idle_killed: 'idle',
          unknown: '...',
        }
        const icon = outcomeMap[a.outcome] ?? '?'
        const cost = a.costUSD > 0 ? formatCost(a.costUSD) : '$0.00'
        const tokens = `in:${formatTokens(a.inputTokens)} out:${formatTokens(a.outputTokens)} cached:${formatTokens(a.cachedTokens)}`
        const dur2 = formatDuration(a.durationMs)
        console.log(`  #${a.attemptNumber} ${a.agent.padEnd(12)} [${icon.padEnd(4)}]  ${cost.padStart(8)}  ${tokens}  ${dur2}  tools:${a.toolCallCount}`)
      }
    }
    console.log(`  TOTAL ${formatCost(run.totalCostUSD)}  in:${formatTokens(run.totalInputTokens)} out:${formatTokens(run.totalOutputTokens)} cached:${formatTokens(run.totalCachedTokens)}`)
  }
  console.log('\n─────────────────────────────────────────')
  const grandTotal = runs.reduce((s, r) => s + r.totalCostUSD, 0)
  console.log(`Grand total: ${formatCost(grandTotal)} across ${runs.length} runs`)
}

export function usageCommand() {
  return new Command('usage')
    .description('Show token spend and cost breakdown across chanakya runs. Default: opens TUI.')
    .option('--since <days>d', 'Only show runs from last N days (e.g. --since 7d)')
    .option('--json', 'Output raw JSON (ChanakyaRunUsage[])')
    .option('--last <n>', 'Quick text summary of last N runs (no TUI)', '10')
    .option('--period <p>', 'Period for TUI: today|7d|30d|month|all (default: 7d)')
    .option('--live', 'Live tail of task:decision events')
    .action(async (opts: UsageOpts, cmd: Command) => {
      // Compute since date
      let sinceDate: Date | undefined
      if (opts.since) {
        const match = opts.since.match(/^(\d+)d?$/)
        if (match) {
          const days = parseInt(match[1]!, 10)
          sinceDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
        }
      }

      const lastN = parseInt(opts.last, 10) || 10
      const interactive = !!(process.stdout.isTTY && process.stdin.isTTY)
      const lastExplicit = cmd.getOptionValueSource('last') === 'cli'
      const mode = chooseUsageMode(opts, lastExplicit, interactive)

      if (mode === 'json') {
        const runs = await aggregateUsage({ since: sinceDate, limit: lastN })
        console.log(JSON.stringify(runs, null, 2))
        return
      }

      if (mode === 'text') {
        const runs = await aggregateUsage({ since: sinceDate, limit: lastN })
        renderTextSummary(runs)
        return
      }

      // mode === 'tui': try Ink; fall back to text if not available
      try {
        // Dynamic import keeps ink/react out of the startup bundle entirely
        // and ensures we only load them when actually opening the TUI
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const ink = require('ink') as typeof import('ink')
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const ReactLib = require('react') as typeof import('react')
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { Dashboard } = require('../../observability/usage/dashboard') as typeof import('../../observability/usage/dashboard')

        const periodArg = (opts.period as 'today' | '7d' | '30d' | 'month' | 'all' | undefined) ?? '7d'
        const element = ReactLib.createElement(Dashboard, { defaultPeriod: periodArg, live: opts.live })
        const { waitUntilExit } = ink.render(element)
        await waitUntilExit()
      } catch (_err) {
        // Ink not available — fall back to text
        const periodArg = (opts.period as 'today' | '7d' | '30d' | 'month' | 'all' | undefined) ?? '7d'
        const runs = await aggregateByPeriod(periodArg)
        renderTextSummary(runs)
      }
    })
}

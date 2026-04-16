import { Command } from 'commander'
import { readGeminiRunTokens, GeminiRunTokens } from '../../adapters/gemini-adapter'
import { listClaudeSessions, ClaudeSessionTokens } from '../../adapters/claude-adapter'
import path from 'path'
import fs from 'fs/promises'
// import { listRuns, RunRow } from '../../memory/sqlite' // Removed

const GEMINI_COST = { in: 1.25, out: 10.00 } // per 1M tokens
const CLAUDE_COST = { in: 3.00, out: 15.00, cacheWrite: 3.75, cacheRead: 0.30 }

interface UsageOpts {
  since?: string
  json?: boolean
  last: number // Added
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return n.toString()
}

function claudeCost(sess: ClaudeSessionTokens): number {
  return (sess.inputTokens / 1_000_000) * CLAUDE_COST.in
    + (sess.outputTokens / 1_000_000) * CLAUDE_COST.out
    + (sess.cacheCreationTokens / 1_000_000) * CLAUDE_COST.cacheWrite
    + (sess.cacheReadTokens / 1_000_000) * CLAUDE_COST.cacheRead
}

function geminiCost(g: GeminiRunTokens): number {
  return (g.inputTokens / 1_000_000) * GEMINI_COST.in
    + (g.outputTokens / 1_000_000) * GEMINI_COST.out
}

export function usageCommand() {
  return new Command('usage')
    .description('Show token spend summary')
    .option('--since <days>d', 'Only show runs from last N days')
    .option('--json', 'Output raw JSON')
    .option('--last <n>', 'Show last N runs', '1') // Added
    .action(async (opts: UsageOpts) => {
      let sinceDate: Date | undefined
      if (opts.since) {
        const days = parseInt(opts.since.replace('d', ''), 10)
        sinceDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
      }

      interface RunRow {
        id: string
        created_at: string
        updated_at: string
      }

      const listRunsFromFilesystem = async (): Promise<RunRow[]> => {
        const runsDir = path.join(process.cwd(), '.chanakya', 'runs')
        let runIds: { id: string; mtime: Date }[] = []
        try {
          const entries = await fs.readdir(runsDir, { withFileTypes: true })
          for (const entry of entries) {
            if (entry.isDirectory()) {
              const runPath = path.join(runsDir, entry.name)
              const stats = await fs.stat(runPath)
              runIds.push({ id: entry.name, mtime: stats.mtime })
            }
          }
        } catch (error) {
          console.error(`Error reading runs directory: ${runsDir}`, error)
          return []
        }

        runIds.sort((a, b) => b.mtime.getTime() - a.mtime.getTime()) // Newest first

        return runIds.map(run => ({
          id: run.id,
          created_at: run.mtime.toISOString(),
          updated_at: run.mtime.toISOString(),
        }))
      }

      let runs: RunRow[] = await listRunsFromFilesystem()
      if (sinceDate) {
        runs = runs.filter(r => new Date(r.created_at) >= sinceDate!)
      }
      runs = runs.slice(0, parseInt(opts.last.toString(), 10))

      const results = await Promise.all(runs.map(async (run) => {
        const start = new Date(run.created_at)
        const end = new Date(run.updated_at)

        const [gemini, claudeSessions] = await Promise.all([
          readGeminiRunTokens(run.id),
          listClaudeSessions(path.resolve(process.cwd()), start, end),
        ])

        const harnessTotal = claudeSessions.reduce((s, c) => s + claudeCost(c), 0)
        const subagentTotal = gemini ? geminiCost(gemini) : 0
        const totalCost = harnessTotal + subagentTotal

        return { runId: run.id, date: run.created_at.split('T')[0], gemini, claude: claudeSessions, harnessTotal, subagentTotal, totalCost }
      }))

      if (opts.json) {
        console.log(JSON.stringify(results.map(r => ({
          runId: r.runId,
          date: r.date,
          harness: r.claude,
          subagent: r.gemini,
          totalCost: r.totalCost,
        })), null, 2))
        return
      }

      console.log('Chanakya Usage Grouped by Run')
      console.log('══════════════════════════════════════════')
      for (const run of results) {
        console.log(`chanakya run ${run.runId.substring(0, 8)}  ${run.date}`)
        for (const sess of run.claude) {
          const cost = claudeCost(sess)
          console.log(`  harness   ${sess.models.join(',')||'claude'}  in:${formatTokens(sess.inputTokens)}  out:${formatTokens(sess.outputTokens)}  cache_r:${formatTokens(sess.cacheReadTokens)}  $${cost.toFixed(2)}`)
        }
        if (run.gemini) {
          const g = run.gemini
          const cost = geminiCost(g)
          console.log(`  subagent  ${g.model}  in:${formatTokens(g.inputTokens)}  out:${formatTokens(g.outputTokens)}  cached:${formatTokens(g.cachedTokens)}  $${cost.toFixed(2)}`)
        }
        console.log(`  TOTAL $${run.totalCost.toFixed(2)}`)
        console.log()
      }
      console.log('Est. cost formula: claude in:$3/1M out:$15/1M cache_write:$3.75/1M cache_read:$0.30/1M')
      console.log('                   gemini in:$1.25/1M out:$10/1M')
    })
}

import { Command } from 'commander'
import { listAllGeminiRuns, GeminiRunTokens } from '../../adapters/gemini-adapter'
import { listClaudeSessions, ClaudeSessionTokens } from '../../adapters/claude-adapter'
import path from 'path'
import { getDb } from '../../memory/sqlite'

const GEMINI_COST = { in: 1.25, out: 10.00 } // per 1M tokens
const CLAUDE_COST = { in: 3.00, out: 15.00, cacheWrite: 3.75, cacheRead: 0.30 }

interface UsageOpts {
  since?: string
  json?: boolean
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return n.toString()
}

export function usageCommand() {
  return new Command('usage')
    .description('Show token spend summary')
    .option('--since <days>d', 'Only show runs from last N days')
    .option('--json', 'Output raw JSON')
    .action(async (opts: UsageOpts) => {
      let sinceDate: Date | undefined
      if (opts.since) {
        const days = parseInt(opts.since.replace('d', ''), 10)
        sinceDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
      }

      const db = getDb()
      let query = 'SELECT id, started_at, completed_at FROM runs'
      const params: any[] = []
      if (sinceDate) {
        query += ' WHERE started_at >= ?'
        params.push(sinceDate.toISOString())
      }
      query += ' ORDER BY started_at DESC LIMIT 100'

      const runs = db.prepare(query).all(...params) as { id: string, started_at: string, completed_at: string }[]
      
      const results = await Promise.all(runs.map(async (run) => {
        const start = new Date(run.started_at)
        const end = new Date(run.completed_at)
        
        // Gemini
        // We'll simulate fetching gemini tokens for this run ID
        // Note: listAllGeminiRuns logic isn't easily reusable per-run without changes,
        // but let's assume we use it as is or implement a per-run fetcher if needed.
        // For now, let's keep it simple.
        
        const claude = await listClaudeSessions(path.resolve(process.cwd()), start, end)
        
        return {
          runId: run.id,
          date: run.started_at.split('T')[0],
          claude
        }
      }))

      if (opts.json) {
        console.log(JSON.stringify(results, null, 2))
        return
      }

      console.log('Chanakya Usage Grouped by Run')
      console.log('══════════════════════════════════════════')
      for (const run of results) {
        console.log(`chanakya run ${run.runId.substring(0, 8)}  ${run.date}`)
        for (const sess of run.claude) {
          const cost = (sess.inputTokens / 1_000_000) * CLAUDE_COST.in + (sess.outputTokens / 1_000_000) * CLAUDE_COST.out + (sess.cacheCreationTokens / 1_000_000) * CLAUDE_COST.cacheWrite + (sess.cacheReadTokens / 1_000_000) * CLAUDE_COST.cacheRead
          console.log(`  harness   ${sess.models.join(',')}  in:${formatTokens(sess.inputTokens)}  out:${formatTokens(sess.outputTokens)}  cache_r:${formatTokens(sess.cacheReadTokens)}  $${cost.toFixed(2)}`)
        }
      }
      console.log('\nEst. cost formula: claude in:$3/1M out:$15/1M cache_write:$3.75/1M cache_read:$0.30/1M')
    })
}

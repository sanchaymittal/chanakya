import { Command } from 'commander'
import { listAllGeminiRuns, GeminiRunTokens } from '../../adapters/gemini-adapter'
import { listClaudeSessions, ClaudeSessionTokens } from '../../adapters/claude-adapter'
import path from 'path'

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

      const geminiRuns = await listAllGeminiRuns(sinceDate)
      const claudeSessions = await listClaudeSessions(path.resolve(process.cwd()), sinceDate)

      if (opts.json) {
        let geminiIn = 0, geminiOut = 0, geminiCached = 0
        for (const run of geminiRuns) {
          geminiIn += run.inputTokens
          geminiOut += run.outputTokens
          geminiCached += run.cachedTokens
        }
        const geminiCost = (geminiIn / 1_000_000) * GEMINI_COST.in + (geminiOut / 1_000_000) * GEMINI_COST.out

        let claudeIn = 0, claudeOut = 0, claudeCW = 0, claudeCR = 0
        for (const sess of claudeSessions) {
          claudeIn += sess.inputTokens
          claudeOut += sess.outputTokens
          claudeCW += sess.cacheCreationTokens
          claudeCR += sess.cacheReadTokens
        }
        const claudeCost = (claudeIn / 1_000_000) * CLAUDE_COST.in + (claudeOut / 1_000_000) * CLAUDE_COST.out + (claudeCW / 1_000_000) * CLAUDE_COST.cacheWrite + (claudeCR / 1_000_000) * CLAUDE_COST.cacheRead

        console.log(JSON.stringify({
          gemini: {
            runs: geminiRuns,
            totalInput: geminiIn,
            totalOutput: geminiOut,
            totalCached: geminiCached,
            estCostUSD: geminiCost
          },
          claude: {
            sessions: claudeSessions,
            totalInput: claudeIn,
            totalOutput: claudeOut,
            totalCacheCreation: claudeCW,
            totalCacheRead: claudeCR,
            estCostUSD: claudeCost
          }
        }, null, 2))
        return
      }

      // Format output
      console.log('Token Usage — All Time')
      console.log('══════════════════════════════════════════')
      console.log('')

      console.log(`GEMINI AGENT RUNS (${geminiRuns.length} runs)`)
      let geminiIn = 0, geminiOut = 0, geminiCached = 0
      for (const run of geminiRuns) {
        console.log(`  Run ${run.runId.substring(0, 8)}  ${run.startTime.toISOString().split('T')[0]}  ${run.model}  in:${formatTokens(run.inputTokens)}  out:${formatTokens(run.outputTokens)}  cached:${formatTokens(run.cachedTokens)}`)
        geminiIn += run.inputTokens
        geminiOut += run.outputTokens
        geminiCached += run.cachedTokens
      }
      const geminiCost = (geminiIn / 1_000_000) * GEMINI_COST.in + (geminiOut / 1_000_000) * GEMINI_COST.out
      console.log(`  TOTAL GEMINI   in:${formatTokens(geminiIn)}  out:${formatTokens(geminiOut)}  cached:${formatTokens(geminiCached)}`)
      console.log(`  Est. cost: $${geminiCost.toFixed(2)}`)
      console.log('')

      console.log(`CLAUDE ORCHESTRATOR SESSIONS (${claudeSessions.length} sessions)`)
      let claudeIn = 0, claudeOut = 0, claudeCW = 0, claudeCR = 0
      for (const sess of claudeSessions) {
        console.log(`  Session ${sess.sessionId.substring(0, 8)}  ${sess.startTime.toISOString().split('T')[0]}  in:${formatTokens(sess.inputTokens)}  out:${formatTokens(sess.outputTokens)}  cache_create:${formatTokens(sess.cacheCreationTokens)}  cache_read:${formatTokens(sess.cacheReadTokens)}`)
        claudeIn += sess.inputTokens
        claudeOut += sess.outputTokens
        claudeCW += sess.cacheCreationTokens
        claudeCR += sess.cacheReadTokens
      }
      const claudeCost = (claudeIn / 1_000_000) * CLAUDE_COST.in + (claudeOut / 1_000_000) * CLAUDE_COST.out + (claudeCW / 1_000_000) * CLAUDE_COST.cacheWrite + (claudeCR / 1_000_000) * CLAUDE_COST.cacheRead
      console.log(`  TOTAL CLAUDE   in:${formatTokens(claudeIn)}  out:${formatTokens(claudeOut)}  cache_create:${formatTokens(claudeCW)}  cache_read:${formatTokens(claudeCR)}`)
      console.log(`  Est. cost: $${claudeCost.toFixed(2)}`)
    })
}

import chalk from 'chalk'
import { getRunMeta as getRun, getRunTokenDetail } from '../../observability/events-jsonl'
import type { TokenUsageRow } from '../../memory/sqlite'

function fmt(n: number): string {
  return n.toLocaleString('en-US')
}

function col(s: string, width: number): string {
  return s.length >= width ? s.slice(0, width) : s + ' '.repeat(width - s.length)
}

export function tokensCommand(runId: string): void {
  const run = getRun(runId)
  if (!run) {
    console.error(chalk.red(`Run not found: ${runId}`))
    process.exit(1)
  }

  const rows = getRunTokenDetail(runId)
  if (rows.length === 0) {
    console.log(chalk.dim(`No token data for run ${runId}`))
    return
  }

  const SEP = '─'.repeat(72)
  console.log(chalk.cyan(`\nToken usage — run ${runId}`))
  console.log(SEP)
  console.log(
    `${col('task', 18)} ${col('source', 20)} ${col('in', 9)} ${col('out', 9)} cached`
  )
  console.log(SEP)

  let totalIn = 0
  let totalOut = 0
  let totalCached = 0

  for (const row of rows) {
    const taskLabel = row.task_id ? row.task_id.slice(0, 8) : '(harness)'
    console.log(
      `${col(taskLabel, 18)} ${col(row.source, 20)} ${col(fmt(row.input_tokens), 9)} ${col(fmt(row.output_tokens), 9)} ${fmt(row.cached_tokens)}`
    )
    totalIn += row.input_tokens
    totalOut += row.output_tokens
    totalCached += row.cached_tokens
  }

  console.log(SEP)
  console.log(
    chalk.bold(
      `${col('TOTAL', 18)} ${col('', 20)} ${col(fmt(totalIn), 9)} ${col(fmt(totalOut), 9)} ${fmt(totalCached)}`
    )
  )
  console.log()
}

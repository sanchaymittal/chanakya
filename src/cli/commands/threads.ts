import chalk from 'chalk'
import { getRunThreads } from '../../observability/events-jsonl'

export function threadsCommand(runId: string): void {
  console.log(chalk.cyan(`\nChanakya › Threads for run: ${runId}\n`))

  const threads = getRunThreads(runId)

  if (threads.length === 0) {
    console.log(chalk.dim('  No threads found for this run.'))
    return
  }

  // Header
  console.log(chalk.bold('  ID'.padEnd(40) + 'Status'.padEnd(15) + 'Agent'.padEnd(15) + 'Parent'))
  console.log(chalk.dim('  ' + '-'.repeat(85)))

  for (const t of threads) {
    const statusColor = t.status === 'completed' ? chalk.green : (t.status === 'failed' ? chalk.red : chalk.yellow)
    
    console.log(
      '  ' + 
      t.id.padEnd(38) + 
      statusColor(t.status.padEnd(15)) + 
      t.agent_name.padEnd(15) + 
      (t.parent_id || 'root')
    )
  }
  console.log()
}

import chalk from 'chalk'
import { getRunThreads } from '../../memory/sqlite'

export function threadsCommand(runId: string): void {
  const threads = getRunThreads(runId)

  if (threads.length === 0) {
    console.log(chalk.dim(`No threads found for run: ${runId}`))
    return
  }

  console.log(chalk.cyan(`\nThreads: ${runId} (${threads.length} threads)\n`))
  for (const t of threads) {
    const icon = t.status === 'completed' ? chalk.green('✓') : t.status === 'failed' ? chalk.red('✗') : chalk.yellow('⋯')
    const parent = t.parent_thread_id ? chalk.dim(` (parent: ${t.parent_thread_id.slice(0, 8)})`) : ''
    console.log(`  ${icon} [${t.thread_id.slice(0, 8)}] ${t.agent_name} — ${t.status}${parent}`)
  }
  console.log()
}

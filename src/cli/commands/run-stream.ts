import chalk from 'chalk'
import { query } from '../../memory/mempalace'

export function streamCommand(runId: string, opts: { thread?: string } = {}): void {
  let events = query(runId)

  if (opts.thread) {
    events = events.filter(e => e.threadId === opts.thread)
  }

  if (events.length === 0) {
    console.log(chalk.dim(`No events found for run: ${runId}${opts.thread ? ` (thread: ${opts.thread})` : ''}`))
    return
  }

  const title = opts.thread ? `Stream (thread ${opts.thread.slice(0, 8)})` : 'Stream'
  console.log(chalk.cyan(`\n${title}: ${runId} (${events.length} events)\n`))
  
  for (const e of events) {
    const ts = new Date(e.ts).toLocaleTimeString()
    const threadPrefix = e.threadId ? chalk.dim(`[${e.threadId.slice(0, 8)}] `) : ''
    console.log(`${chalk.dim(ts)} ${threadPrefix}${chalk.yellow(e.type)} ${JSON.stringify(e.payload)}`)
  }
  console.log()
}

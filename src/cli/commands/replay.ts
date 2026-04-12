import chalk from 'chalk'
import { query } from '../../memory/mempalace'
import { getRunEvents } from '../../memory/sqlite'

export function replayCommand(runId: string): void {
  const events = query(runId)

  if (events.length === 0) {
    console.log(chalk.dim(`No events found for run: ${runId}`))
    return
  }

  console.log(chalk.cyan(`\nReplay: ${runId} (${events.length} events)\n`))
  for (const e of events) {
    const ts = new Date(e.ts).toLocaleTimeString()
    console.log(`${chalk.dim(ts)} ${chalk.yellow(e.type)} ${JSON.stringify(e.payload)}`)
  }
  console.log()
}

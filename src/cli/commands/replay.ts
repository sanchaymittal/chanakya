import chalk from 'chalk'
import { query } from '../../memory/mempalace'
import { formatEvent, formatEventStream } from '../formatters/event-formatter'
import type { FormatOptions } from '../formatters/event-formatter'


export function replayCommand(runId: string, opts: FormatOptions = {}): void {
  const events = query(runId)

  if (events.length === 0) {
    console.log(chalk.dim(`No events found for run: ${runId}`))
    return
  }

  console.log(chalk.cyan(`\nReplay: ${runId} (${events.length} events)\n`))

  if (opts.json) {
    for (const e of events) {
      console.log(formatEvent(e, opts))
    }
  } else {
    const lines = formatEventStream(events, opts)
    for (const line of lines) {
      console.log(line)
    }
  }
  console.log()
}

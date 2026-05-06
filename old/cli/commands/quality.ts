/**
 * chanakya quality <run-id> — print derived quality metrics for a run as JSON.
 *
 * Reads `.chanakya/events/<runId>.jsonl` (or $CHANAKYA_EVENTS_DIR), reconstructs
 * the event list, and prints the same metrics that the Phoenix exporter attaches
 * to the AGENT span (see computeQualityMetrics in eventToSpan.ts).
 */

import fs from 'fs'
import path from 'path'
import chalk from 'chalk'
import { computeQualityMetrics } from '../../observability/phoenix'
import type { ChanakayaEvent } from '../../observability/phoenix'

function eventsDir(): string {
  return process.env.CHANAKYA_EVENTS_DIR ?? path.resolve('.chanakya/events')
}

function readEvents(file: string): ChanakayaEvent[] {
  const contents = fs.readFileSync(file, 'utf8')
  return contents
    .split('\n')
    .filter(Boolean)
    .map(line => {
      try {
        return JSON.parse(line) as ChanakayaEvent
      } catch {
        return undefined
      }
    })
    .filter((e): e is ChanakayaEvent => e !== undefined)
}

export function qualityCommand(runId: string): void {
  const file = path.join(eventsDir(), `${runId}.jsonl`)
  if (!fs.existsSync(file)) {
    console.error(chalk.red(`Run not found: ${runId} (no events file at ${file})`))
    process.exit(1)
  }

  const events = readEvents(file)
  const metrics = computeQualityMetrics(events)

  console.log(JSON.stringify({ runId, ...metrics }, null, 2))
}

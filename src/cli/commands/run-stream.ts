import fs from 'fs'
import path from 'path'
import chalk from 'chalk'
import chokidar from 'chokidar'
import { formatEvent, formatEventStream } from '../formatters/event-formatter'
import type { FormatOptions } from '../formatters/event-formatter'
import type { MemEvent } from '../../memory/mempalace'

const EVENTS_DIR = path.resolve('.chanakya/events')

/**
 * Stream events for a run in real time by tailing the JSONL file.
 * Exits when the run completes (task_complete or task_failed) or on Ctrl-C.
 */
export async function runStreamCommand(
  runId: string,
  opts: FormatOptions & { follow?: boolean } = {}
): Promise<void> {
  const file = path.join(EVENTS_DIR, `${runId}.jsonl`)

  if (!fs.existsSync(file)) {
    // Wait briefly for the file to appear (run may be starting)
    await new Promise<void>((resolve, reject) => {
      const watcher = fs.watch(EVENTS_DIR, { persistent: false }, () => {
        if (fs.existsSync(file)) {
          watcher.close()
          resolve()
        }
      })
      // Timeout after 5s
      setTimeout(() => {
        watcher.close()
        reject(new Error(`No event file found for run: ${runId}`))
      }, 5000)
    }).catch((err: Error) => {
      console.error(chalk.red(err.message))
      process.exit(1)
    })
  }

  // Read existing events first
  const existingLines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
  const existingEvents: MemEvent[] = existingLines.map(l => JSON.parse(l) as MemEvent)

  console.log(chalk.cyan(`\nStream: ${runId} (${existingEvents.length} events)\n`))

  if (opts.json) {
    for (const e of existingEvents) {
      process.stdout.write(formatEvent(e, opts) + '\n')
    }
  } else {
    const lines = formatEventStream(existingEvents, opts)
    for (const line of lines) {
      console.log(line)
    }
  }

  if (!opts.follow) {
    return
  }

  // Tail: watch for new lines using chokidar for cross-platform reliability
  // fs.watch is unreliable on macOS fsevents under load; chokidar uses polling
  let offset = fs.existsSync(file) ? fs.statSync(file).size : 0
  let done = false

  const watcher = chokidar.watch(file, {
    persistent: true,
    awaitWriteFinish: {
      stabilityThreshold: 100,
      pollInterval: 100,
    },
  })

  watcher.on('change', () => {
    if (done) return
    const stat = fs.statSync(file)
    if (stat.size <= offset) return
    const buf = Buffer.alloc(stat.size - offset)
    const fd = fs.openSync(file, 'r')
    fs.readSync(fd, buf, 0, buf.length, offset)
    fs.closeSync(fd)
    offset = stat.size

    const newLines = buf.toString('utf8').split('\n').filter(Boolean)
    const newEvents: MemEvent[] = newLines.map(l => {
      try { return JSON.parse(l) as MemEvent } catch { return null }
    }).filter(Boolean) as MemEvent[]

    if (opts.json) {
      for (const e of newEvents) {
        process.stdout.write(formatEvent(e, opts) + '\n')
      }
    } else {
      const lines = formatEventStream(newEvents, opts)
      for (const line of lines) {
        console.log(line)
      }
    }

    // Stop watching when run completes
    if (newEvents.some(e => e.type === 'task_complete' || e.type === 'task_failed')) {
      done = true
      watcher.close()
    }
  })

  // Handle Ctrl-C
  process.on('SIGINT', () => {
    done = true
    watcher.close()
    process.exit(0)
  })

  // Keep alive while watching
  await new Promise<void>(resolve => {
    watcher.on('close', resolve)
  })
}

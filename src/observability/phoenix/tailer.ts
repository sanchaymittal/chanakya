/**
 * tailer.ts
 * Watches the .chanakya/events/ directory for JSONL files and ships completed
 * runs to Phoenix as OTel spans.
 *
 * Flow:
 *  1. On start, scan all existing *.jsonl files → build and export run spans.
 *  2. Watch for new files / file changes → re-export updated runs.
 *  3. SIGINT → flush buffered spans and exit.
 */

import fs from 'fs'
import path from 'path'
import type { ChanakayaEvent } from './eventToSpan'
import { buildRunSpan } from './eventToSpan'
import { exportSpanTree, flushProvider } from './exporter'

const DEFAULT_EVENTS_DIR = path.resolve('.chanakya/events')

export interface TailerOptions {
  eventsDir?: string
  endpoint?: string
  sinceRunId?: string
  verbose?: boolean
}

function readEvents(file: string): ChanakayaEvent[] {
  try {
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
  } catch {
    return []
  }
}

function runIdFromFile(file: string): string {
  return path.basename(file, '.jsonl')
}

function processFile(file: string, opts: TailerOptions): void {
  const runId = runIdFromFile(file)
  const events = readEvents(file)
  if (events.length === 0) return

  const span = buildRunSpan(runId, events)
  exportSpanTree(span)

  const spanCount = 1 + span.children.reduce(
    (acc, child) => acc + 1 + child.children.length,
    0
  )

  if (opts.verbose !== false) {
    process.stderr.write(`[phoenix] shipped ${spanCount} spans from run ${runId.slice(0, 8)}\n`)
  }
}

export async function startTailer(opts: TailerOptions = {}): Promise<() => Promise<void>> {
  const eventsDir = opts.eventsDir ?? DEFAULT_EVENTS_DIR

  if (!fs.existsSync(eventsDir)) {
    process.stderr.write(`[phoenix] events dir not found: ${eventsDir}\n`)
    process.stderr.write(`[phoenix] no runs to export yet — watching for new files\n`)
  }

  // Collect files to process
  const getFiles = (): string[] => {
    try {
      return fs.readdirSync(eventsDir)
        .filter(f => f.endsWith('.jsonl'))
        .map(f => path.join(eventsDir, f))
    } catch {
      return []
    }
  }

  // If --since given, filter to files newer than sinceRunId's mtime
  let sinceTime: number | undefined
  if (opts.sinceRunId) {
    const sinceFile = path.join(eventsDir, `${opts.sinceRunId}.jsonl`)
    try {
      sinceTime = fs.statSync(sinceFile).mtimeMs
    } catch {
      process.stderr.write(`[phoenix] warn: --since run ${opts.sinceRunId} not found, exporting all\n`)
    }
  }

  // Initial pass: process all existing files
  const files = getFiles()
  for (const file of files) {
    if (sinceTime !== undefined) {
      try {
        const mtime = fs.statSync(file).mtimeMs
        if (mtime < sinceTime) continue
      } catch {
        continue
      }
    }
    processFile(file, opts)
  }

  // Watch for changes
  let watcher: fs.FSWatcher | undefined
  const processedFiles = new Set<string>()

  if (fs.existsSync(eventsDir)) {
    watcher = fs.watch(eventsDir, (eventType, filename) => {
      if (!filename || !filename.endsWith('.jsonl')) return
      const file = path.join(eventsDir, filename)
      // Debounce repeated events by tracking last-seen mtime
      try {
        const mtime = fs.statSync(file).mtimeMs
        const key = `${file}:${mtime}`
        if (processedFiles.has(key)) return
        processedFiles.add(key)
        setTimeout(() => processedFiles.delete(key), 5000)
      } catch {
        return
      }
      processFile(file, opts)
    })
  }

  // Return stop function
  return async (): Promise<void> => {
    if (watcher) {
      watcher.close()
    }
    await flushProvider()
  }
}

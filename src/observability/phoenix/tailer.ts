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
import type { ChanakayaEvent, TokenCounts } from './eventToSpan'
import { buildRunSpan } from './eventToSpan'
import { exportSpanTree, flushProvider } from './exporter'
import { readGeminiRunTokens } from '../../adapters/gemini-adapter'
import { listClaudeSessions } from '../../adapters/claude-adapter'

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

/**
 * Extract token counts from Gemini + Claude adapters for a given run.
 * Returns undefined if no tokens are available (best-effort, never throws).
 */
async function resolveTokens(
  runId: string,
  events: ChanakayaEvent[]
): Promise<{ tokens?: TokenCounts; modelName?: string }> {
  // Try Gemini adapter first
  try {
    const gemini = await readGeminiRunTokens(runId)
    if (gemini && (gemini.inputTokens > 0 || gemini.outputTokens > 0)) {
      return {
        tokens: {
          promptTokens: gemini.inputTokens,
          completionTokens: gemini.outputTokens,
          totalTokens: gemini.inputTokens + gemini.outputTokens,
        },
        modelName: gemini.model !== 'unknown' ? gemini.model : undefined,
      }
    }
  } catch {
    // Gemini adapter unavailable — fall through
  }

  // Try Claude adapter: find run start/end from events
  const sorted = [...events].sort((a, b) => new Date(a.ts).getTime() - new Date(b.ts).getTime())
  const first = sorted[0]
  const last = sorted[sorted.length - 1]
  if (!first || !last) return {}

  try {
    const runStart = new Date(first.ts)
    const runEnd = new Date(last.ts)
    // Add 30s buffer on each side to catch harness sessions that overlap
    runStart.setSeconds(runStart.getSeconds() - 30)
    runEnd.setSeconds(runEnd.getSeconds() + 30)

    const claudeSessions = await listClaudeSessions(process.cwd(), runStart, runEnd)
    if (claudeSessions.length > 0) {
      const totalIn = claudeSessions.reduce((s, c) => s + c.inputTokens, 0)
      const totalOut = claudeSessions.reduce((s, c) => s + c.outputTokens, 0)
      if (totalIn > 0 || totalOut > 0) {
        const allModels = claudeSessions.flatMap(c => c.models)
        const modelName = allModels[0] ?? undefined
        return {
          tokens: {
            promptTokens: totalIn,
            completionTokens: totalOut,
            totalTokens: totalIn + totalOut,
          },
          modelName,
        }
      }
    }
  } catch {
    // Claude adapter unavailable
  }

  return {}
}

// Cache to avoid re-scanning adapters on every fs.watch event
const tokenCache = new Map<string, { tokens?: TokenCounts; modelName?: string; cachedAt: number }>()
const TOKEN_CACHE_TTL_MS = 10_000

async function resolveTokensCached(
  runId: string,
  events: ChanakayaEvent[]
): Promise<{ tokens?: TokenCounts; modelName?: string }> {
  const cached = tokenCache.get(runId)
  if (cached && Date.now() - cached.cachedAt < TOKEN_CACHE_TTL_MS) {
    return { tokens: cached.tokens, modelName: cached.modelName }
  }
  const result = await resolveTokens(runId, events)
  tokenCache.set(runId, { ...result, cachedAt: Date.now() })
  return result
}

/**
 * Returns true if events contain a terminal event:
 *  - type === 'run_complete' (any status) written by the harness at run end
 * This gates export so we emit one final flush per run rather than re-exporting
 * partial traces on every JSONL append. See audit finding F-08 / option (a).
 */
function hasTerminalEvent(events: ChanakayaEvent[]): boolean {
  return events.some(
    e =>
      e.type === 'run_complete'
  )
}

// LRU cap configurable via env var (default 10 000)
const EXPORTED_RUNS_LRU_CAP = (() => {
  const val = Number(process.env.CHANAKYA_PHOENIX_EXPORTED_LRU_CAP)
  return Number.isFinite(val) && val > 0 ? val : 10_000
})()

/** Map-based LRU set — insertion-order eviction. Exported for testability. */
export class LRUSet {
  private readonly _map = new Map<string, true>()

  constructor(readonly cap: number) {}

  has(key: string): boolean {
    return this._map.has(key)
  }

  add(key: string): void {
    this._map.set(key, true)
    if (this._map.size > this.cap) {
      const oldest = this._map.keys().next().value
      if (oldest !== undefined) this._map.delete(oldest)
    }
  }

  get size(): number {
    return this._map.size
  }
}

// Tracks runIds already exported — bounded LRU replacing the old unbounded Set.
const exportedRuns = new LRUSet(EXPORTED_RUNS_LRU_CAP)

async function processFile(file: string, opts: TailerOptions): Promise<void> {
  const runId = runIdFromFile(file)

  // Skip if already exported
  if (exportedRuns.has(runId)) return

  const events = readEvents(file)
  if (events.length === 0) return

  // Gate: only export once a terminal event has been written to the file
  if (!hasTerminalEvent(events)) return

  exportedRuns.add(runId)

  const { tokens, modelName } = await resolveTokensCached(runId, events)

  const span = buildRunSpan(runId, events, tokens, modelName)
  exportSpanTree(span)

  const spanCount = 1 + span.children.reduce(
    (acc, child) => acc + 1 + child.children.length,
    0
  )

  if (opts.verbose !== false) {
    const tokenInfo = tokens ? ` (tokens: ${tokens.totalTokens})` : ''
    process.stderr.write(`[phoenix] shipped ${spanCount} spans from run ${runId.slice(0, 8)}${tokenInfo}\n`)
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
  const initialProcessing: Promise<void>[] = []
  for (const file of files) {
    if (sinceTime !== undefined) {
      try {
        const mtime = fs.statSync(file).mtimeMs
        if (mtime < sinceTime) continue
      } catch {
        continue
      }
    }
    initialProcessing.push(processFile(file, opts))
  }
  await Promise.all(initialProcessing)

  // Watch for changes
  let watcher: fs.FSWatcher | undefined

  if (fs.existsSync(eventsDir)) {
    watcher = fs.watch(eventsDir, (eventType, filename) => {
      if (!filename || !filename.endsWith('.jsonl')) return
      const file = path.join(eventsDir, filename)
      // processFile is idempotent: exportedRuns LRU prevents double-export per run
      processFile(file, opts).catch(err => {
        process.stderr.write(`[phoenix] error processing ${filename}: ${err}\n`)
      })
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

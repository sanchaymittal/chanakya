/**
 * chanakya observe — tail events.jsonl files and ship to Phoenix as OTel spans.
 *
 * Usage:
 *   chanakya observe [--endpoint <url>] [--events-dir <path>] [--since <runId>] [--notify]
 *
 * Options:
 *   --endpoint   OTLP HTTP endpoint (default: http://localhost:6006/v1/traces)
 *                Also reads PHOENIX_OTLP_ENDPOINT env var.
 *   --events-dir Directory containing *.jsonl run event files
 *                (default: .chanakya/events)
 *   --since      Resume from a specific runId (skip older files by mtime)
 *   --quiet      Suppress progress logging to stderr
 *   --notify     Print cascade transition alerts to stdout and emit desktop
 *                notifications (or terminal bell if node-notifier unavailable).
 *                Also controlled by CHANAKYA_OBSERVE_NOTIFY=true env var.
 *
 * NOTE: exit_code and signal from run_complete events are NOT explicitly surfaced
 * here because observe is a pure OTel span exporter (no human-facing console
 * renderer). The raw event payload — including exit_code and signal — is passed
 * through unchanged by the tailer → Phoenix. Use `chanakya replay` for human-
 * readable exit-code display.
 */

import { startTailer, DEFAULT_ENDPOINT } from '../../observability/phoenix'
import fs from 'fs'
import path from 'path'

// ── Cascade tracking ────────────────────────────────────────────────────────

interface RunCascadeState {
  /** agent_started events seen so far for this run */
  agents: Array<{ agent: string; ts: string }>
  /** setInterval handle for elapsed ticks */
  tickTimer?: NodeJS.Timeout
  /** when the first agent_started occurred */
  firstAgentTs?: string
}

const cascadeState = new Map<string, RunCascadeState>()

function tryNotify(message: string): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const notifier = require('node-notifier')
    notifier.notify({ title: 'Chanakya Cascade', message })
  } catch {
    // Fall back to terminal bell
    process.stdout.write('\x07')
  }
}

function formatCascadeLine(ts: string, runId: string, attempt: number, agent: string, duration: number, prevAgent: string): string {
  const bold = `\x1b[1m`
  const red = `\x1b[31m`
  const reset = `\x1b[0m`
  const yellow = `\x1b[33m`
  const cyan = `\x1b[36m`
  return `${cyan}[${ts}]${reset} ${bold}${runId}${reset} ${red}CASCADE${reset} attempt#${attempt} agent=${yellow}${agent}${reset} (after ${duration}s on ${prevAgent})`
}

function formatElapsedLine(ts: string, runId: string, agent: string, elapsed: number): string {
  const green = `\x1b[32m`
  const cyan = `\x1b[36m`
  const reset = `\x1b[0m`
  return `${cyan}[${ts}]${reset} ${runId} ${green}agent:elapsed${reset} agent=${agent} elapsed=${elapsed}s`
}

/**
 * Inspect events from a file and detect cascade transitions.
 * Called on every fs watch event / initial scan to catch new agent_started events.
 */
function detectCascade(file: string, notify: boolean): void {
  const runId = path.basename(file, '.jsonl')

  let lines: string[]
  try {
    lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
  } catch {
    return
  }

  const state = cascadeState.get(runId) ?? { agents: [] }

  for (const line of lines) {
    let ev: { type?: string; payload?: Record<string, unknown>; ts?: string }
    try {
      ev = JSON.parse(line)
    } catch {
      continue
    }

    if (ev.type !== 'agent_started') continue

    const agent = (ev.payload?.agent as string) ?? 'unknown'
    const ts = ev.ts ?? new Date().toISOString()

    // Skip if we already recorded this agent_started (by timestamp)
    if (state.agents.some(a => a.ts === ts)) continue

    state.agents.push({ agent, ts })

    if (!state.firstAgentTs) {
      state.firstAgentTs = ts
    }

    const attempt = state.agents.length

    if (attempt >= 2) {
      // Cascade transition
      const prevAgent = state.agents[attempt - 2].agent
      const prevTs = state.agents[attempt - 2].ts
      const duration = Math.round((new Date(ts).getTime() - new Date(prevTs).getTime()) / 1000)

      const logLine = formatCascadeLine(ts, runId, attempt, agent, duration, prevAgent)
      process.stdout.write(logLine + '\n')

      if (notify) {
        tryNotify(`Cascade #${attempt} on ${runId}: ${agent} (after ${duration}s on ${prevAgent})`)
      }
    }
  }

  cascadeState.set(runId, state)
}

/**
 * Start elapsed-time tick timers for active runs.
 * Fires every 30s, printing agent:elapsed for each run still alive.
 */
function startElapsedTicks(notify: boolean): NodeJS.Timeout {
  return setInterval(() => {
    const now = new Date()
    for (const [runId, state] of cascadeState.entries()) {
      if (state.agents.length === 0) continue
      const currentAgent = state.agents[state.agents.length - 1].agent
      const startTs = state.firstAgentTs ?? state.agents[0].ts
      const elapsed = Math.round((now.getTime() - new Date(startTs).getTime()) / 1000)
      const line = formatElapsedLine(now.toISOString(), runId, currentAgent, elapsed)
      process.stdout.write(line + '\n')

      if (notify) {
        tryNotify(`${runId}: ${currentAgent} running for ${elapsed}s`)
      }
    }
  }, 30_000)
}

// ── Command entry ───────────────────────────────────────────────────────────

export async function observeCommand(opts: {
  endpoint?: string
  eventsDir?: string
  since?: string
  quiet?: boolean
  notify?: boolean
}): Promise<void> {
  if (opts.endpoint) {
    process.env.PHOENIX_OTLP_ENDPOINT = opts.endpoint
  }

  const notify = opts.notify || process.env.CHANAKYA_OBSERVE_NOTIFY === 'true'

  // Initial scan for cascade detection on existing files
  const eventsDir = opts.eventsDir ?? path.resolve('.chanakya/events')
  if (fs.existsSync(eventsDir)) {
    const files = fs.readdirSync(eventsDir).filter(f => f.endsWith('.jsonl'))
    for (const file of files) {
      detectCascade(path.join(eventsDir, file), notify)
    }
  }

  // Start elapsed ticks if we have any runs or will watch for new ones
  if (notify || true) {
    const tickTimer = startElapsedTicks(notify)
    // Store reference so we can clean up — attach to first run state or global
    cascadeState.set('__tickTimer__', { agents: [], tickTimer } as RunCascadeState)
  }

  const endpoint = process.env.PHOENIX_OTLP_ENDPOINT ?? DEFAULT_ENDPOINT
  process.stderr.write(`[phoenix] shipping events → ${endpoint}\n`)

  const stop = await startTailer({
    eventsDir: opts.eventsDir,
    sinceRunId: opts.since,
    verbose: !opts.quiet,
  })

  process.stderr.write('[phoenix] watching for new runs (Ctrl-C to stop)\n')

  // Flush + exit cleanly on SIGINT
  process.on('SIGINT', async () => {
    process.stderr.write('\n[phoenix] flushing and exiting...\n')
    // Clear elapsed tick timer
    const timerState = cascadeState.get('__tickTimer__')
    if (timerState?.tickTimer) {
      clearInterval(timerState.tickTimer)
    }
    await stop()
    process.exit(0)
  })
}

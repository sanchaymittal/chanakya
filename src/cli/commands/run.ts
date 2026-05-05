import { v4 as uuidv4 } from 'uuid'
import fs from 'node:fs'
import path from 'node:path'
import chokidar from 'chokidar'
import type { AgentName } from '../../agents/catalog'
import chalk from 'chalk'
import { run, resume } from '../../core/orchestrator'
import type { Effort, IntentCategory, SelectionConstraints } from '../../types/task'
import { formatEvent } from '../formatters/event-formatter'
import type { MemEvent } from '../../memory/mempalace'

const KEEP = new Set([
  'agent_started',
  'task:decision',
  'task_complete',
  'task_failed',
  'salvage:committed',
  'salvage:skipped',
  'salvage:push_failed',
])

function keepFn(t: string): boolean {
  return KEEP.has(t) || t.startsWith('state:')
}

/** Exit if our parent has died (PPID becomes 1 = adopted by init). Exported for testing. */
export function _ppidWatcherTick(): void {
  if (process.ppid === 1) {
    console.error('[chanakya] parent process died — exiting orphaned CLI')
    process.exit(2)
  }
}

export async function runCommand(
  intent: string,
  opts: {
    skipReview?: boolean
    agent?: AgentName | 'auto'
    model?: string
    effort?: Effort
    intentCategory?: IntentCategory
    constraints?: SelectionConstraints
    baseBranch?: string
    quiet?: boolean
    runId?: string
    publishMode?: 'pr' | 'none'
    /** Per-tool-call timeout (ms). Threaded to dispatchOneTask via orchestrator → run-coordinator. */
    toolCallTimeoutMs?: number
    /** Per-tool timeout overrides (tool-name → seconds). Threaded to dispatchOneTask. */
    toolCallTimeoutOverrides?: Record<string, number>
  } = {},
): Promise<void> {
  const runId = opts.runId ?? uuidv4()

  console.log(chalk.cyan(`\nChanakya › Starting run for intent:`))
  console.log(chalk.white(`  "${intent}"`))
  console.log(chalk.dim(`  Run ID: ${runId}`))
  console.log(chalk.dim(`  Base:   ${opts.baseBranch ?? 'main'}\n`))

  if (opts.effort || opts.intentCategory || opts.constraints) {
    const bits: string[] = []
    if (opts.effort) bits.push(`effort=${opts.effort}`)
    if (opts.intentCategory) bits.push(`category=${opts.intentCategory}`)
    if (opts.constraints?.maxInputPricePerM !== undefined) bits.push(`max-in=$${opts.constraints.maxInputPricePerM}/M`)
    if (opts.constraints?.maxOutputPricePerM !== undefined) bits.push(`max-out=$${opts.constraints.maxOutputPricePerM}/M`)
    console.log(chalk.dim(`  Selection hints: ${bits.join(', ')}\n`))
  }

  const enableTail = process.stdout.isTTY && !opts.quiet

  // Orphan-exit watchdog: if our parent CC/shell dies and init adopts us, exit.
  // unref() so this interval does not by itself keep the event loop alive.
  const ppidWatcher = setInterval(_ppidWatcherTick, 60000)
  ppidWatcher.unref()

  let watcher: ReturnType<typeof chokidar.watch> | undefined

  if (enableTail) {
    const eventsDir = path.resolve('.chanakya/events')
    const file = path.join(eventsDir, `${runId}.jsonl`)
    fs.mkdirSync(eventsDir, { recursive: true })

    let offset = 0

    watcher = chokidar.watch(file, {
      persistent: true,
      awaitWriteFinish: {
        stabilityThreshold: 100,
        pollInterval: 100,
      },
    })

    watcher.on('add', () => {
      // File appeared — reset offset and read any existing content
      if (fs.existsSync(file)) {
        const stat = fs.statSync(file)
        if (stat.size > offset) {
          const buf = Buffer.alloc(stat.size - offset)
          const fd = fs.openSync(file, 'r')
          fs.readSync(fd, buf, 0, buf.length, offset)
          fs.closeSync(fd)
          offset = stat.size
          _processChunk(buf.toString('utf8'))
        }
      }
    })

    watcher.on('change', () => {
      if (!fs.existsSync(file)) return
      const stat = fs.statSync(file)
      if (stat.size <= offset) return
      const buf = Buffer.alloc(stat.size - offset)
      const fd = fs.openSync(file, 'r')
      fs.readSync(fd, buf, 0, buf.length, offset)
      fs.closeSync(fd)
      offset = stat.size
      _processChunk(buf.toString('utf8'))
    })

    function _processChunk(chunk: string): void {
      const newLines = chunk.split('\n').filter(Boolean)
      const newEvents: MemEvent[] = newLines.map(l => {
        try { return JSON.parse(l) as MemEvent } catch { return null }
      }).filter((e): e is MemEvent => e !== null)

      for (const e of newEvents) {
        if (keepFn(e.type)) {
          const formatted = formatEvent(e)
          console.log(formatted)
        }
      }
    }

    // Handle SIGINT — use process.once to prevent listener accumulation in tests
    process.once('SIGINT', () => {
      if (watcher) {
        watcher.close().then(() => process.exit(0)).catch(() => process.exit(0))
      } else {
        process.exit(0)
      }
    })
  }

  try {
    const result = await run(intent, {
      skipReview: opts.skipReview,
      agent: opts.agent,
      model: opts.model,
      effort: opts.effort,
      intentCategory: opts.intentCategory,
      constraints: opts.constraints,
      runId,
      publishMode: opts.publishMode,
      toolCallTimeoutMs: opts.toolCallTimeoutMs,
      toolCallTimeoutOverrides: opts.toolCallTimeoutOverrides,
    })
    _printResult(result)
  } catch (err) {
    console.error(chalk.red(`\n✗ Run failed:`), err instanceof Error ? err.message : String(err))
    process.exitCode = 1
    return
  } finally {
    clearInterval(ppidWatcher)
    if (watcher) {
      // Grace period to flush any pending events before closing
      await new Promise<void>(r => setTimeout(r, 200))
      await new Promise<void>(r => watcher!.close().then(r).catch(r))
    }
    // Adapter daemons (e.g. opencode `serve` on port 4800) may keep TCP
    // sockets alive past run termination, blocking event-loop drain.
    // Force-exit after a short flush window so the CLI cannot zombie.
    setTimeout(() => process.exit(process.exitCode ?? 0), 500).unref()
  }
}

export async function resumeCommand(runId: string, opts: { skipReview?: boolean } = {}): Promise<void> {
  console.log(chalk.cyan(`\nChanakya › Resuming run:`))
  console.log(chalk.white(`  "${runId}"\n`))

  try {
    const result = await resume(runId, { skipReview: opts.skipReview })
    _printResult(result)
  } catch (err) {
    console.error(chalk.red(`\n✗ Resume failed:`), err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
}

function _printResult(result: { runId: string; finalState: string; status: string; summary: string; diff?: string }): void {
  const icon = result.status === 'success' ? chalk.green('✓') : chalk.yellow('~')
  console.log(chalk.green(`\n✓ Run completed`))
  console.log(chalk.dim(`  Run ID:      ${result.runId}`))
  console.log(chalk.dim(`  Final state: ${result.finalState}`))
  console.log(`  ${icon} Status: ${result.status}`)
  console.log(chalk.dim(`  Summary: ${result.summary}`))

  if (result.diff) {
    console.log(chalk.dim(`\n--- diff ---`))
    console.log(result.diff)
  }

  console.log()
}

import { v4 as uuidv4 } from 'uuid'
import fs from 'node:fs'
import path from 'node:path'
import chokidar from 'chokidar'
import chalk from 'chalk'
import { dispatchOneTask } from '../../core/dispatch-one-task'
import { loadSubagentTemplate } from '../../runtime/subagent-template-loader'
import { SpawnAgentStreamFormatter } from '../formatters/spawn-agent-stream-formatter'
import { createRun, getRun, updateRunState } from '../../memory/sqlite'
import { emit } from '../../memory/mempalace'
import type { IntentCategory, PublishMode } from '../../types/task'
import type { MemEvent } from '../../memory/mempalace'

export async function spawnAgentCommand(
  name: string,
  prompt: string,
  opts: {
    system?: string
    model?: string
    agent?: string
    type?: IntentCategory
    publishMode?: PublishMode
    /** Per-tool-call timeout (ms). Passed directly to DispatchOneTaskInput to avoid process.env mutation. */
    toolCallTimeoutMs?: number
    /** Per-tool timeout overrides (tool-name → seconds). Passed directly to DispatchOneTaskInput. */
    toolCallTimeoutOverrides?: Record<string, number>
    json?: boolean
  }
): Promise<void> {
  const runId = uuidv4()
  const agentType = opts.agent ?? 'claude-code'
  const intentCategory: IntentCategory = opts.type ?? 'coding'
  const publishMode: PublishMode = opts.publishMode ?? (opts.type === 'reviewing' ? 'none' : 'pr')

  // System prompt resolution
  let systemText: string | undefined
  let model: string | undefined = opts.model

  if (opts.system) {
    // --system literal: use as-is, skip template lookup
    systemText = opts.system
  } else {
    // Try loading template
    const tpl = await loadSubagentTemplate(name)
    if (tpl) {
      systemText = tpl.body
      // Only use template model if --model not explicitly set
      if (!opts.model && tpl.model) {
        model = tpl.model
      }
    }
  }

  // Construct intent
  const intent = systemText
    ? `<<SYSTEM>>\n${systemText}\n<<END>>\n\n${prompt}`
    : prompt

  // Initialize the run row BEFORE dispatchOneTask. The events table has a FK to runs(id);
  // without this, every Session.append fires SQLITE_CONSTRAINT_FOREIGNKEY and the dispatch
  // ultimately fails. `chanakya run` does this via orchestrator.run() — spawn-agent bypasses
  // the orchestrator and must initialize the row itself. `getRun` guard makes the call safe
  // for tests that pre-create the run.
  if (!getRun(runId)) {
    createRun(runId, intent, 'main')
    // Mirror orchestrator.run(): emit run:created so the streaming watcher's event-file
    // tail picks up the run from the start (otherwise the file may be created later by
    // the first session.append and the chokidar 'add' fires on a partial chunk).
    emit(runId, 'run:created', { runId, intent })
  }

  // Stream watcher — active when TTY and not --json (matches run.ts gate semantics).
  // Piped consumers (CI, redirect to file, MCP stdio) get clean output without stream pollution.
  const enableStream = process.stdout.isTTY && !opts.json

  let watcher: ReturnType<typeof chokidar.watch> | undefined
  const formatter = new SpawnAgentStreamFormatter({
    agentName: agentType,
    intent: prompt,
    model,
  })

  if (enableStream) {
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
        const out = formatter.ingest(e)
        if (out) process.stdout.write(out + '\n')
      }
    }

    process.once('SIGINT', () => {
      if (watcher) {
        watcher.close().then(() => process.exit(0)).catch(() => process.exit(0))
      } else {
        process.exit(0)
      }
    })
  }

  // Mirror orchestrator state-machine transitions so `chanakya status <runId>`
  // shows accurate state instead of leaving the row at 'queued' forever.
  updateRunState(runId, 'executing')

  try {
    const result = await dispatchOneTask({
      runId,
      taskId: 'spawn',
      name,
      intent,
      agentType,
      baseBranch: 'main',
      model,
      intentCategory,
      publishMode,
      // Thread timeout fields directly instead of via process.env so multiple
      // concurrent spawn-agent dispatches each get their own effective timeout.
      toolCallTimeoutMs: opts.toolCallTimeoutMs,
      toolCallTimeoutOverrides: opts.toolCallTimeoutOverrides,
    })

    // Transition to terminal state for `chanakya status` parity with orchestrator.run().
    updateRunState(runId, result.status === 'success' ? 'completed' : 'failed')

    // Emit collapse summary after dispatch settles
    if (enableStream) {
      const collapse = formatter.finalize()
      if (collapse) process.stdout.write(collapse + '\n')
    }

    if (opts.json) {
      const lastDecision = result.decisionChain?.[result.decisionChain.length - 1]
      console.log(JSON.stringify({
        runId,
        status: result.status,
        model: lastDecision?.model ?? model,
        agent: lastDecision?.agent ?? agentType,
        prUrl: result.prUrl,
        summary: result.summary,
        decisionChain: result.decisionChain,
      }))
      return
    }

    // TTY + reviewing: colorize BLOCKER/NIT/FINDING lines
    if (process.stdout.isTTY && intentCategory === 'reviewing' && result.summary) {
      for (const line of result.summary.split('\n')) {
        if (line.startsWith('BLOCKER:')) {
          console.log(chalk.red.bold('BLOCKER:') + line.slice('BLOCKER:'.length))
        } else if (line.startsWith('NIT:')) {
          console.log(chalk.yellow('NIT:') + line.slice('NIT:'.length))
        } else if (line.startsWith('FINDING:')) {
          console.log(chalk.cyan('FINDING:') + line.slice('FINDING:'.length))
        } else if (line) {
          console.log(line)
        }
      }
      return
    }

    // Plain output matching _printResult style in run.ts
    const icon = result.status === 'success' ? chalk.green('✓') : chalk.yellow('~')
    console.log(chalk.green(`\n✓ spawn-agent completed`))
    console.log(chalk.dim(`  Run ID:  ${runId}`))
    console.log(`  ${icon} Status: ${result.status}`)
    console.log(chalk.dim(`  Summary: ${result.summary}`))
    if (result.prUrl) {
      console.log(chalk.dim(`  PR:      ${result.prUrl}`))
    }
    console.log()
  } catch (err) {
    updateRunState(runId, 'failed')
    console.error(chalk.red('✗ spawn-agent failed:'), err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  } finally {
    if (watcher) {
      // Grace period to flush any pending events before closing
      await new Promise<void>(r => setTimeout(r, 200))
      await new Promise<void>(r => watcher!.close().then(r).catch(r))
    }
  }
}

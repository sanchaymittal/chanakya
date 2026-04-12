import { v4 as uuidv4 } from 'uuid'
import { transition } from './state-machine'
import { schedule } from './scheduler'
import { plan } from '../agents/planner'
import { review } from '../agents/reviewer'
import { curate } from '../agents/memory-curator'
import { build as buildContext } from '../runtime/context-builder'
import { spawn } from '../runtime/spawner'
import { emit } from '../memory/mempalace'
import {
  createRun,
  updateRunState,
  createTask,
  updateTaskState,
  appendEvent,
} from '../memory/sqlite'
import {
  writeRunState,
  writeTaskSpec,
  writeContext,
  writeReview,
  writeLearning,
} from '../artifacts/store'
import { GeminiCLIAdapter } from '../adapters/cli/gemini'
import { ClaudeCLIAdapter } from '../adapters/cli/claude'
import { AnthropicProvider } from '../adapters/reasoning/anthropic'
import type { CLIAdapter, ReasoningProvider } from '../types/provider'
import type { RunState } from '../types/state'
import type { TaskSpec, WorkOutput } from '../types/artifacts'

export interface OrchestratorOptions {
  provider?: ReasoningProvider
  adapter?: CLIAdapter
  baseBranch?: string
  skipReview?: boolean
}

export interface RunResult {
  runId: string
  finalState: RunState
  tasks: Array<{ id: string; intent: string; status: string }>
}

export async function run(intent: string, opts: OrchestratorOptions = {}): Promise<RunResult> {
  const runId = uuidv4()
  const provider = opts.provider ?? new AnthropicProvider()
  const baseBranch = opts.baseBranch ?? 'main'

  // Select CLI adapter: prefer gemini, fall back to claude
  let adapter = opts.adapter
  if (!adapter) {
    const gemini = new GeminiCLIAdapter()
    adapter = (await gemini.available()) ? gemini : new ClaudeCLIAdapter()
  }

  // Initialize run
  createRun(runId, intent)
  let state: RunState = 'queued'
  writeRunState(runId, state)
  emit(runId, 'run:created', { runId, intent })

  function advance(event: Parameters<typeof transition>[1]): void {
    state = transition(state, event)
    updateRunState(runId, state)
    writeRunState(runId, state)
    appendEvent(runId, `state:${state}`, { state })
    emit(runId, `state:${state}`, { state })
  }

  try {
    // Planning
    advance('start_planning')
    const tasks = await plan(intent, provider)
    advance('planning_done')

    // Register tasks in SQLite
    for (const task of tasks) {
      createTask(task.id, runId, 'implementer')
      writeTaskSpec(runId, task)
    }

    // Schedule
    const sched = schedule(tasks)
    advance('schedule')

    // Context + Execution per batch
    advance('build_context')
    advance('start_execution')

    const taskResults: Map<string, WorkOutput> = new Map()

    for (const batch of sched.batches) {
      await Promise.all(
        batch.map(async (task: TaskSpec) => {
          updateTaskState(task.id, 'context_building')
          const ctx = await buildContext(task, runId)
          writeContext(runId, task.id, ctx)

          updateTaskState(task.id, 'executing')
          const output = await spawn(task, ctx, adapter!, runId, baseBranch)
          taskResults.set(task.id, output)

          updateTaskState(task.id, output.status === 'success' ? 'completed' : 'failed')
        })
      )
    }

    // Review phase (unless skipped)
    advance('start_review')
    let allPassed = true
    if (!opts.skipReview) {
      for (const task of tasks) {
        const output = taskResults.get(task.id)
        if (!output) continue
        const reviewPacket = await review(task, output, provider)
        writeReview(runId, task.id, reviewPacket)
        if (!reviewPacket.pass) allPassed = false
        emit(runId, 'task:reviewed', { taskId: task.id, pass: reviewPacket.pass })
      }
    }

    advance('approve')
    advance('merge')

    // Learning
    advance('start_learning')
    const learnings = await curate(runId, intent, provider)
    writeLearning(runId, learnings)
    advance('complete')

    const taskSummary = tasks.map(t => ({
      id: t.id,
      intent: t.intent,
      status: taskResults.get(t.id)?.status ?? 'unknown',
    }))

    return { runId, finalState: state, tasks: taskSummary }
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err)
    // Attempt to transition to failed if possible
    try { advance('fail') } catch { /* may already be in terminal state */ }
    emit(runId, 'run:error', { error: errorMsg })
    appendEvent(runId, 'run:error', { error: errorMsg })
    throw err
  }
}

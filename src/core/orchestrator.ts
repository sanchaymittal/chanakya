import { v4 as uuidv4 } from 'uuid'
import { transition } from './state-machine'
import { emit } from '../memory/mempalace'
import { createRun, updateRunState, appendEvent, getRun } from '../memory/sqlite'
import { writeRunState } from '../artifacts/store'
import { RunCoordinator } from '../coordinator/run-coordinator'
import type { RunState } from '../types/state'
import type { AgentName } from '../agents/catalog'
import type { Effort, IntentCategory, SelectionConstraints } from '../types/task'

export interface OrchestratorOptions {
  agent?: AgentName | 'auto'
  model?: string
  baseBranch?: string
  /** Reserved for future reviewer wiring — gates the 'reviewing' state when a real reviewer is dispatched. */
  skipReview?: boolean
  effort?: Effort
  intentCategory?: IntentCategory
  constraints?: SelectionConstraints
  runId?: string
  publishMode?: 'pr' | 'none'
  /** Per-tool-call timeout (ms). Threaded to dispatchOneTask via run-coordinator. */
  toolCallTimeoutMs?: number
  /** Per-tool timeout overrides (tool-name → seconds). Threaded to dispatchOneTask. */
  toolCallTimeoutOverrides?: Record<string, number>
}

export interface RunResult {
  runId: string
  finalState: RunState
  status: 'success' | 'failure' | 'partial'
  diff?: string
  summary: string
}

export async function run(intent: string, opts: OrchestratorOptions = {}): Promise<RunResult> {
  const runId = opts.runId ?? uuidv4()

  const baseBranch = opts.baseBranch ?? 'main'
  createRun(runId, intent, baseBranch)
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
    // queued → executing
    advance('start_execution')

    const coordinator = new RunCoordinator()
    const coordResult = await coordinator.execute({
      runId,
      intent,
      agent: opts.agent,
      model: opts.model,
      baseBranch: opts.baseBranch,
      effort: opts.effort,
      intentCategory: opts.intentCategory,
      constraints: opts.constraints,
      publishMode: opts.publishMode,
      toolCallTimeoutMs: opts.toolCallTimeoutMs,
      toolCallTimeoutOverrides: opts.toolCallTimeoutOverrides,
    })

    if (coordResult.finalStatus === 'failure') {
      try { advance('fail') } catch { /* already terminal */ }
      return { runId, finalState: state, status: 'failure', summary: intent }
    }

    // executing → completed (reviewing fires only when a real reviewer is dispatched)
    advance('complete')

    return {
      runId,
      finalState: state,
      status: coordResult.finalStatus,
      summary: intent,
    }
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err)
    try { advance('fail') } catch { /* already terminal */ }
    emit(runId, 'run:error', { error: errorMsg })
    appendEvent(runId, 'run:error', { error: errorMsg })
    throw err
  }
}

export async function resume(runId: string, opts: Pick<OrchestratorOptions, 'skipReview'> = {}): Promise<RunResult> {
  const existing = getRun(runId)
  if (!existing) throw new Error(`Run not found: ${runId}`)

  let state: RunState = existing.state
  function advance(event: Parameters<typeof transition>[1]): void {
    state = transition(state, event)
    updateRunState(runId, state)
    writeRunState(runId, state)
    appendEvent(runId, `state:${state}`, { state })
    emit(runId, `state:${state}`, { state })
  }

  try {
    if (state !== 'completed' && state !== 'failed') {
      appendEvent(runId, 'run:resuming', { ts: new Date().toISOString() })
    }

    const coordinator = new RunCoordinator()
    const coordResult = await coordinator.resume(runId)

    if (coordResult.finalStatus === 'failure') {
      if (state !== 'failed') {
        try { advance('fail') } catch { /* already terminal */ }
      }
      return { runId, finalState: state, status: 'failure', summary: existing.intent }
    }

    // Advance from wherever we paused to completed.
    // Acceptable resume pre-states: queued, executing, reviewing.
    if (state === 'queued') {
      advance('start_execution')
      advance('complete')
    } else if (state === 'executing') {
      advance('complete')
    } else if (state === 'reviewing') {
      advance('complete')
    }
    // if already completed/failed, leave as-is

    return {
      runId,
      finalState: state,
      status: coordResult.finalStatus,
      summary: existing.intent,
    }
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err)
    if (state !== 'failed') {
      try { advance('fail') } catch { /* already terminal */ }
    }
    emit(runId, 'run:error', { error: errorMsg })
    appendEvent(runId, 'run:error', { error: errorMsg })
    throw err
  }
}

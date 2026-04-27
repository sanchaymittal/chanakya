import { v4 as uuidv4 } from 'uuid'
import { transition } from './state-machine'
import { emit } from '../memory/mempalace'
import { createRun, updateRunState, appendEvent, getRun } from '../memory/sqlite'
import { writeRunState } from '../artifacts/store'
import { RunCoordinator } from '../coordinator/run-coordinator'
import type { RunState } from '../types/state'
import type { AgentName } from '../agents/catalog'

export interface OrchestratorOptions {
  agent?: AgentName | 'auto'
  model?: string
  baseBranch?: string
  skipReview?: boolean
}

export interface RunResult {
  runId: string
  finalState: RunState
  status: 'success' | 'failure' | 'partial'
  diff?: string
  summary: string
}

export async function run(intent: string, opts: OrchestratorOptions = {}): Promise<RunResult> {
  const runId = uuidv4()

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
    // queued → planning → decomposed → scheduled → context_built → executing
    advance('start_planning')
    advance('planning_done')
    advance('schedule')
    advance('build_context')
    advance('start_execution')

    const coordinator = new RunCoordinator()
    const coordResult = await coordinator.execute({
      runId,
      intent,
      agent: opts.agent,
      model: opts.model,
      baseBranch: opts.baseBranch,
    })

    if (coordResult.finalStatus === 'failure') {
      try { advance('fail') } catch { /* already terminal */ }
      return { runId, finalState: state, status: 'failure', summary: intent }
    }

    // executing → reviewing → approved → merged → learning → completed
    advance('start_review')
    advance('approve')
    advance('merge')
    advance('start_learning')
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

    // Advance from wherever we paused to completed
    if (state === 'executing' || state === 'queued' || state === 'planning' || state === 'scheduled' || state === 'context_built') {
      state = 'executing' // normalize pre-review states
      if (!opts.skipReview) {
        advance('start_review')
        advance('approve')
      }
      advance('merge')
      advance('start_learning')
      advance('complete')
    } else if (state === 'reviewing') {
      if (!opts.skipReview) advance('approve')
      advance('merge')
      advance('start_learning')
      advance('complete')
    } else if (state === 'approved') {
      advance('merge')
      advance('start_learning')
      advance('complete')
    } else if (state === 'merged') {
      advance('start_learning')
      advance('complete')
    } else if (state === 'learning') {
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

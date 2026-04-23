import { v4 as uuidv4 } from 'uuid'
import { transition } from './state-machine'
import { emit } from '../memory/mempalace'
import { createRun, updateRunState, appendEvent } from '../memory/sqlite'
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

export type RunState =
  | 'queued'
  | 'planning'
  | 'decomposed'
  | 'scheduled'
  | 'context_built'
  | 'executing'
  | 'reviewing'
  | 'approved'
  | 'merged'
  | 'learning'
  | 'completed'
  | 'failed'
  | 'retrying'

export type StateEvent =
  | 'start_planning'
  | 'planning_done'
  | 'schedule'
  | 'build_context'
  | 'start_execution'
  | 'start_review'
  | 'approve'
  | 'merge'
  | 'start_learning'
  | 'complete'
  | 'fail'
  | 'retry'

export type StateTransition = {
  from: RunState
  event: StateEvent
  to: RunState
}

export const TRANSITIONS: StateTransition[] = [
  { from: 'queued',        event: 'start_planning',  to: 'planning'      },
  { from: 'planning',      event: 'planning_done',   to: 'decomposed'    },
  { from: 'decomposed',    event: 'schedule',        to: 'scheduled'     },
  { from: 'scheduled',     event: 'build_context',   to: 'context_built' },
  { from: 'context_built', event: 'start_execution', to: 'executing'     },
  { from: 'executing',     event: 'start_review',    to: 'reviewing'     },
  { from: 'reviewing',     event: 'approve',         to: 'approved'      },
  { from: 'approved',      event: 'merge',           to: 'merged'        },
  { from: 'merged',        event: 'start_learning',  to: 'learning'      },
  { from: 'learning',      event: 'complete',        to: 'completed'     },
  { from: 'executing',     event: 'fail',            to: 'failed'        },
  { from: 'reviewing',     event: 'fail',            to: 'failed'        },
  { from: 'failed',        event: 'retry',           to: 'retrying'      },
  { from: 'retrying',      event: 'start_execution', to: 'executing'     },
]

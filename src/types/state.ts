export type RunState =
  | 'queued'
  | 'executing'
  | 'reviewing'
  | 'completed'
  | 'failed'

export type StateEvent =
  | 'start_execution'
  | 'start_review'
  | 'complete'
  | 'fail'

export type StateTransition = {
  from: RunState
  event: StateEvent
  to: RunState
}

export const TRANSITIONS: StateTransition[] = [
  { from: 'queued',     event: 'start_execution', to: 'executing'  },
  { from: 'executing',  event: 'start_review',    to: 'reviewing'  },
  { from: 'reviewing',  event: 'complete',        to: 'completed'  },
  { from: 'executing',  event: 'complete',        to: 'completed'  },
  { from: 'executing',  event: 'fail',            to: 'failed'     },
  { from: 'reviewing',  event: 'fail',            to: 'failed'     },
  { from: 'queued',     event: 'fail',            to: 'failed'     },
]

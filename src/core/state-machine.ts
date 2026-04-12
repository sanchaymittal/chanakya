import { TRANSITIONS } from '../types/state'
import type { RunState, StateEvent } from '../types/state'

export class InvalidTransitionError extends Error {
  constructor(current: RunState, event: StateEvent) {
    super(`Invalid transition: cannot apply event '${event}' in state '${current}'`)
    this.name = 'InvalidTransitionError'
  }
}

export function transition(current: RunState, event: StateEvent): RunState {
  const match = TRANSITIONS.find(t => t.from === current && t.event === event)
  if (!match) {
    throw new InvalidTransitionError(current, event)
  }
  return match.to
}

export function canTransition(current: RunState, event: StateEvent): boolean {
  return TRANSITIONS.some(t => t.from === current && t.event === event)
}

export function availableEvents(current: RunState): StateEvent[] {
  return TRANSITIONS.filter(t => t.from === current).map(t => t.event)
}

import { readEventsAfter, type TailResult } from '../subagent-store.js'

export interface TailInput {
  subagentId: string
  since?: number
  limit?: number
}

const DEFAULT_LIMIT = 100
const MAX_LIMIT = 1000

export function tail(input: TailInput): TailResult {
  if (!input.subagentId) {
    throw new Error('subagentId is required')
  }
  const since = Math.max(0, Number(input.since ?? 0))
  const limit = Math.min(
    MAX_LIMIT,
    Math.max(1, Number(input.limit ?? DEFAULT_LIMIT)),
  )
  return readEventsAfter(input.subagentId, since, limit)
}

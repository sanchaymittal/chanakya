/**
 * Projections layer — derived queryable views over the canonical event log.
 *
 * Usage:
 *   import { toProjectionEvents, threadTree, spanTree, tokenRollup, stateTimeline } from '../runtime/projections'
 *   const events = toProjectionEvents(getEventsSince(runId))
 *   const tree = threadTree(events)
 *   const spans = spanTree(events)
 *   const tokens = tokenRollup(events)
 *   const timeline = stateTimeline(events)
 *
 * All projections are pure functions: (events: ProjectionEvent[]) => <Projection>.
 * They never read SQL or JSONL directly — callers fetch events via getEventsSince.
 */

export { toProjectionEvents } from './types'
export type { ProjectionEvent } from './types'

export { threadTree } from './thread-tree'
export type { ThreadNode, ThreadTree } from './thread-tree'

export { spanTree } from './span-tree'
export type { SpanNode, SpanTree, SpanState } from './span-tree'

export { tokenRollup } from './token-rollup'
export type { TokenBucket, TokenRollup } from './token-rollup'

export { stateTimeline } from './state-timeline'
export type { TimelineEntry, TimelineState } from './state-timeline'

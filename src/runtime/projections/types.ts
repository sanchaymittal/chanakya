/**
 * Shared types for the projections layer.
 *
 * Projections are pure functions: (events: ProjectionEvent[]) => <Projection>.
 * They never read SQL or JSONL directly — callers fetch events via getEventsSince(runId).
 */

import type { EventRow } from '../../memory/sqlite'

/**
 * Normalised event shape consumed by all projections.
 * Callers parse `EventRow.payload` once (here) so individual projections
 * receive structured data rather than raw JSON strings.
 */
export interface ProjectionEvent {
  id: number
  runId: string
  threadId: string | null
  type: string
  payload: unknown
  ts: string
}

/**
 * Convert raw EventRow[] (from getEventsSince) into ProjectionEvent[].
 * JSON parse failures fall back to the raw string rather than throwing.
 */
export function toProjectionEvents(rows: EventRow[]): ProjectionEvent[] {
  return rows.map(row => {
    let payload: unknown = row.payload
    try { payload = JSON.parse(row.payload) } catch { /* keep raw string */ }
    return {
      id: row.id,
      runId: row.run_id,
      threadId: row.thread_id,
      type: row.type,
      payload,
      ts: row.ts,
    }
  })
}

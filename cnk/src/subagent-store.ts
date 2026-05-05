/**
 * JSONL append-only event store, scoped per subagentId.
 * Plus an in-memory map of AbortControllers so the cancel tool can reach
 * the adapter that's still running inside a detached dispatch promise.
 *
 * Events are envelope-wrapped: { id, ts, event } per line. The `id` is a
 * monotonic counter scoped to one subagentId; resets per process. Cursor-poll
 * by id via `readEventsAfter`.
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AgentEvent } from './adapter.js'

export type StoredPayload =
  | AgentEvent
  | { type: 'subagent_started'; agent: string; model?: string; cwd: string }

export interface StoredEvent {
  id: number
  ts: string
  event: StoredPayload
}

const TERMINAL_TYPES = new Set(['done', 'error'])

function home(): string {
  return process.env.CNK_HOME ?? join(homedir(), '.cnk')
}

function subagentDir(): string {
  return join(home(), 'subagents')
}

function subagentPath(subagentId: string): string {
  return join(subagentDir(), `${subagentId}.jsonl`)
}

const _aborters = new Map<string, AbortController>()
const _eventCounters = new Map<string, number>()

export function registerAborter(subagentId: string, ac: AbortController): void {
  _aborters.set(subagentId, ac)
}

export function getAborter(subagentId: string): AbortController | undefined {
  return _aborters.get(subagentId)
}

export function deregisterAborter(subagentId: string): void {
  _aborters.delete(subagentId)
}

export function appendEvent(
  subagentId: string,
  event: StoredPayload,
): StoredEvent {
  mkdirSync(subagentDir(), { recursive: true })
  const id = (_eventCounters.get(subagentId) ?? 0) + 1
  _eventCounters.set(subagentId, id)
  const stored: StoredEvent = {
    id,
    ts: new Date().toISOString(),
    event,
  }
  appendFileSync(subagentPath(subagentId), JSON.stringify(stored) + '\n', 'utf8')
  return stored
}

export interface TailResult {
  events: StoredEvent[]
  nextCursor: number
  terminalReached: boolean
}

export function readEventsAfter(
  subagentId: string,
  since: number,
  limit: number,
): TailResult {
  const path = subagentPath(subagentId)
  if (!existsSync(path)) {
    return { events: [], nextCursor: since, terminalReached: false }
  }
  const all: StoredEvent[] = []
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      all.push(JSON.parse(trimmed) as StoredEvent)
    } catch {
      // skip malformed line
    }
  }
  const filtered = all.filter((e) => e.id > since)
  const limited = filtered.slice(0, limit)
  const lastReturnedId =
    limited.length > 0
      ? limited[limited.length - 1]!.id
      : all.length > 0
        ? all[all.length - 1]!.id
        : since
  const terminalReached = all.some((e) => TERMINAL_TYPES.has(e.event.type))
  return { events: limited, nextCursor: lastReturnedId, terminalReached }
}

/** Test-only: clear in-memory state. Tests should also rmdir CNK_HOME. */
export function _resetForTests(): void {
  _aborters.clear()
  _eventCounters.clear()
}

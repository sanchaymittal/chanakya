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

const TERMINAL_TYPES = new Set(['done', 'error', 'agent_init_failed'])
const SUBAGENT_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SUBAGENT_ID_PREVIEW_LIMIT = 64

function home(): string {
  return process.env.CNK_HOME ?? join(homedir(), '.cnk')
}

function subagentDir(): string {
  return join(home(), 'subagents')
}

function formatSubagentIdForError(subagentId: string): string {
  const preview =
    subagentId.length > SUBAGENT_ID_PREVIEW_LIMIT
      ? `${subagentId.slice(0, SUBAGENT_ID_PREVIEW_LIMIT)}...`
      : subagentId
  return JSON.stringify(preview)
}

function assertValidSubagentId(subagentId: string): void {
  if (!SUBAGENT_ID_RE.test(subagentId)) {
    throw new Error(
      `invalid subagentId (expected UUID v4): ${formatSubagentIdForError(subagentId)}`,
    )
  }
}

function subagentPath(subagentId: string): string {
  assertValidSubagentId(subagentId)
  return join(subagentDir(), `${subagentId}.jsonl`)
}

export const HOT_EVENTS_CAP = 64
const IDLE_SWEEP_MS = 10 * 60 * 1000

const _aborters = new Map<string, AbortController>()
const _eventCounters = new Map<string, number>()
const _hotEvents = new Map<string, StoredEvent[]>()
const _hotLastAccess = new Map<string, number>()

/** Move entry to end of Map so it's the most-recently-used. */
function touchHot(subagentId: string): void {
  const events = _hotEvents.get(subagentId)
  if (events !== undefined) {
    _hotEvents.delete(subagentId)
    _hotEvents.set(subagentId, events)
  }
  _hotLastAccess.set(subagentId, Date.now())
}

/** Evict entries with no registered aborter that have been idle > IDLE_SWEEP_MS. */
function sweepIdle(): void {
  const now = Date.now()
  for (const [id, lastAccess] of _hotLastAccess) {
    if (!_aborters.has(id) && now - lastAccess > IDLE_SWEEP_MS) {
      _hotEvents.delete(id)
      _hotLastAccess.delete(id)
    }
  }
}

function readAllEvents(path: string): StoredEvent[] {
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
  return all
}

function cacheEvent(subagentId: string, stored: StoredEvent): void {
  sweepIdle()

  const cached = _hotEvents.get(subagentId)
  if (cached) {
    cached.push(stored)
    touchHot(subagentId)
  } else {
    // Evict LRU entry when at cap
    if (_hotEvents.size >= HOT_EVENTS_CAP) {
      const lruKey = _hotEvents.keys().next().value!
      _hotEvents.delete(lruKey)
      _hotLastAccess.delete(lruKey)
    }
    _hotEvents.set(subagentId, [stored])
    _hotLastAccess.set(subagentId, Date.now())
  }

  if (TERMINAL_TYPES.has(stored.event.type)) {
    _hotEvents.delete(subagentId)
    _hotLastAccess.delete(subagentId)
  }
}

export function registerAborter(subagentId: string, ac: AbortController): void {
  assertValidSubagentId(subagentId)
  _aborters.set(subagentId, ac)
}

export function getAborter(subagentId: string): AbortController | undefined {
  assertValidSubagentId(subagentId)
  return _aborters.get(subagentId)
}

export function deregisterAborter(subagentId: string): void {
  assertValidSubagentId(subagentId)
  _aborters.delete(subagentId)
}

export function appendEvent(
  subagentId: string,
  event: StoredPayload,
): StoredEvent {
  assertValidSubagentId(subagentId)
  mkdirSync(subagentDir(), { recursive: true })
  const id = (_eventCounters.get(subagentId) ?? 0) + 1
  const stored: StoredEvent = {
    id,
    ts: new Date().toISOString(),
    event,
  }
  appendFileSync(subagentPath(subagentId), JSON.stringify(stored) + '\n', 'utf8')
  _eventCounters.set(subagentId, id)
  cacheEvent(subagentId, stored)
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
  assertValidSubagentId(subagentId)
  const cached = _hotEvents.get(subagentId)
  if (cached) {
    touchHot(subagentId)
  }
  let all = cached
  if (!all) {
    const path = subagentPath(subagentId)
    if (!existsSync(path)) {
      return { events: [], nextCursor: since, terminalReached: false }
    }
    all = readAllEvents(path)
  }
  const startIndex = all.findIndex((e) => e.id > since)
  const filtered = startIndex === -1 ? [] : all.slice(startIndex)
  const limited = filtered.slice(0, limit)
  const computedLastId =
    limited.length > 0
      ? limited[limited.length - 1]!.id
      : all.length > 0
        ? all[all.length - 1]!.id
        : since
  const terminalReached = all.some((e) => TERMINAL_TYPES.has(e.event.type))
  return {
    events: limited,
    nextCursor: Math.max(since, computedLastId),
    terminalReached,
  }
}

/** Test-only: clear in-memory state. Tests should also rmdir CNK_HOME. */
export function _resetForTests(): void {
  _aborters.clear()
  _eventCounters.clear()
  _hotEvents.clear()
  _hotLastAccess.clear()
}

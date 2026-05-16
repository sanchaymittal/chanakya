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
  openSync,
  readSync,
  fstatSync,
  statSync,
  closeSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AgentEvent } from './adapter.js'
import type { ParentContext } from './event-protocol/envelope.js'
import type { BurnRouteType } from './harness/burn.js'
import type { SkillManifestEntry } from './harness/skills.js'

export type StoredPayload =
  | AgentEvent
  | {
      type: 'subagent_started'
      agent: string
      model?: string
      routeType?: BurnRouteType
      cwd: string
      intent?: string
      parentContext?: ParentContext
      skillManifest?: SkillManifestEntry[]
    }

export interface StoredEvent {
  id: number
  ts: string
  event: StoredPayload
}

export const TERMINAL_TYPES = new Set(['done', 'error', 'agent_init_failed'])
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
/** Gate for sweepIdle throttle — run at most once every SWEEP_EVERY_N appends (L129). */
const SWEEP_EVERY_N = 100

const _aborters = new Map<string, AbortController>()
const _eventCounters = new Map<string, number>()
const _hotEvents = new Map<string, StoredEvent[]>()
/** C1 — track disk-file size at last cache reconcile, per subagentId. If
 * an out-of-process writer (worker-entrypoint child) has appended events,
 * statSync(disk).size > _cachedDiskSize.get(id) → re-read disk. */
const _cachedDiskSize = new Map<string, number>()
const _hotLastAccess = new Map<string, number>()
let _appendCount = 0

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
      // C1 — daemon-side maps grow per OOP-spawned subagent (daemon writes
      // subagent_started for each; child writes terminal in its own process,
      // daemon never sees it). Drop counters + size cache on idle sweep so
      // the maps stay bounded.
      _eventCounters.delete(id)
      _cachedDiskSize.delete(id)
    }
  }
}

const READ_TAIL_BYTES = 256 * 1024 // 256 KB cap — L96 OOM fix

/**
 * Read JSONL events from a file, capped at the last READ_TAIL_BYTES bytes to
 * avoid unbounded memory growth on large files (L96).  Warns on malformed
 * lines with line-number + subagentId for debuggability (L101).
 */
function readAllEvents(path: string, subagentId?: string): StoredEvent[] {
  const all: StoredEvent[] = []
  const fd = openSync(path, 'r')
  try {
    const { size } = fstatSync(fd)
    const readSize = Math.min(size, READ_TAIL_BYTES)
    const offset = size - readSize
    const buf = Buffer.allocUnsafe(readSize)
    readSync(fd, buf, 0, readSize, offset)
    // If we truncated, skip the first (possibly partial) line
    let text = buf.toString('utf8')
    if (offset > 0) {
      const nl = text.indexOf('\n')
      text = nl === -1 ? '' : text.slice(nl + 1)
    }
    let lineNo = 0
    for (const line of text.split('\n')) {
      lineNo++
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        all.push(JSON.parse(trimmed) as StoredEvent)
      } catch {
        // L101: log malformed line with context for diagnosis
        console.warn(
          `[subagent-store] malformed JSONL line ${lineNo} for ${subagentId ?? path} — truncated write?`,
        )
      }
    }
  } finally {
    closeSync(fd)
  }
  return all
}

/**
 * Highest id present on disk for a subagent, or 0 if file is missing/empty.
 * Used to re-seed _eventCounters after process restart so new appendEvent
 * calls don't collide with existing JSONL ids (fix-list:69/153).
 * Reads only the last READ_TAIL_BYTES to bound memory (L96).
 */
function readLastIdFromDisk(path: string): number {
  if (!existsSync(path)) return 0
  const fd = openSync(path, 'r')
  let last = 0
  try {
    const { size } = fstatSync(fd)
    const readSize = Math.min(size, READ_TAIL_BYTES)
    const offset = size - readSize
    const buf = Buffer.allocUnsafe(readSize)
    readSync(fd, buf, 0, readSize, offset)
    let text = buf.toString('utf8')
    if (offset > 0) {
      const nl = text.indexOf('\n')
      text = nl === -1 ? '' : text.slice(nl + 1)
    }
    for (const line of text.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const parsed = JSON.parse(trimmed) as StoredEvent
        if (typeof parsed.id === 'number' && parsed.id > last) last = parsed.id
      } catch {
        // skip malformed line in seed scan
      }
    }
  } finally {
    closeSync(fd)
  }
  return last
}

function cacheEvent(subagentId: string, stored: StoredEvent): void {
  // L129: throttle sweepIdle — O(n) scan, run at most once per SWEEP_EVERY_N appends
  _appendCount++
  if (_appendCount % SWEEP_EVERY_N === 0) {
    sweepIdle()
  }

  const cached = _hotEvents.get(subagentId)
  if (cached) {
    cached.push(stored)
    touchHot(subagentId)
  } else {
    // Evict LRU entry when at cap. Drop _eventCounters too so the counter
    // map cannot grow unboundedly across long-running cnk processes
    // (fix-list:119); the next appendEvent for the evicted id will re-seed
    // its counter from disk via readLastIdFromDisk.
    if (_hotEvents.size >= HOT_EVENTS_CAP) {
      const lruKey = _hotEvents.keys().next().value!
      _hotEvents.delete(lruKey)
      _hotLastAccess.delete(lruKey)
      _eventCounters.delete(lruKey)
      _cachedDiskSize.delete(lruKey)
    }
    _hotEvents.set(subagentId, [stored])
    _hotLastAccess.set(subagentId, Date.now())
  }

  if (TERMINAL_TYPES.has(stored.event.type)) {
    // L151: also clear _eventCounters on terminal so map doesn't grow unbounded
    _hotEvents.delete(subagentId)
    _hotLastAccess.delete(subagentId)
    _eventCounters.delete(subagentId)
    _cachedDiskSize.delete(subagentId)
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
  // fix-list:69/153 — _eventCounters resets on process restart (and on LRU
  // eviction per fix-list:119). Seed from the highest id on disk before
  // computing the next id so we never collide with an existing JSONL line.
  const path = subagentPath(subagentId)
  if (!_eventCounters.has(subagentId)) {
    _eventCounters.set(subagentId, readLastIdFromDisk(path))
  }
  const id = (_eventCounters.get(subagentId) ?? 0) + 1
  const stored: StoredEvent = {
    id,
    ts: new Date().toISOString(),
    event,
  }
  appendFileSync(path, JSON.stringify(stored) + '\n', 'utf8')
  _eventCounters.set(subagentId, id)
  cacheEvent(subagentId, stored)
  // C1 — keep _cachedDiskSize in sync after our own append so readEventsAfter
  // doesn't see a stale "disk grew" signal next time.
  try { _cachedDiskSize.set(subagentId, statSync(path).size) } catch { /* race ok */ }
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
  const path = subagentPath(subagentId)
  let all: StoredEvent[] | undefined = cached
      // C1 — out-of-process subagents (spawned via worker-entrypoint) write events
  // directly to JSONL without populating THIS process's _hotEvents cache.
  // If disk has grown beyond what we last cached for this subagent, force
  // a re-read so the daemon's tail handler returns fresh events.
  if (cached && existsSync(path)) {
    const diskSize = statSync(path).size
    const lastSize = _cachedDiskSize.get(subagentId) ?? 0
    if (diskSize > lastSize) {
      all = readAllEvents(path, subagentId)
      _cachedDiskSize.set(subagentId, diskSize)
    }
  }
  // fix-list:122 (CRIT) — partial cache after LRU eviction: fall back to disk
  // if cached first id is ahead of since+1 (gap exists). Note: L219 brief says
  // >= but that defeats the hot cache on every read; > correctly detects gaps.
  if (cached && cached.length > 0 && cached[0]!.id > since + 1) {
    if (existsSync(path)) {
      all = readAllEvents(path, subagentId)
    }
  }
  if (!all) {
    if (!existsSync(path)) {
      return { events: [], nextCursor: since, terminalReached: false }
    }
    all = readAllEvents(path, subagentId)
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
  // L239: only signal terminalReached when the terminal event is within the
  // returned batch; if it's past the limit, caller should keep paginating.
  const terminalReached = limited.some((e) => TERMINAL_TYPES.has(e.event.type))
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
  _cachedDiskSize.clear()
  _appendCount = 0
}

/** Test-only: return current size of _eventCounters map. */
export function _getCountersSizeForTest(): number {
  return _eventCounters.size
}

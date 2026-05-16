/**
 * Unit tests for H3 (registerAborter ordering) and H7 (single terminal event).
 *
 * H3: If appendEvent throws during dispatch() init, the aborter must be
 *     deregistered — no stale entry in the aborter map.
 *
 * H7: Exactly one terminal event (done|error|agent_init_failed) must appear in
 *     the JSONL regardless of whether cancel() or the adapter races to write it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cancel } from '../../src/execution/cancel.js'
import {
  _hasTerminalEmitted,
  _markTerminalEmitted,
  _resetTerminalEmittedForTests,
  _terminalEmittedSizeForTests,
  _TERMINAL_EMITTED_CAP_FOR_TESTS,
  dispatch,
} from '../../src/execution/dispatch.js'
import * as store from '../../src/subagent-store.js'
import type { StoredEvent } from '../../src/subagent-store.js'
import { bootStores, closeStores } from '../../src/event-protocol/registry.js'
import { makeNotifyForTest } from '../helpers/notify.js'

let tmpHome: string

beforeEach(async () => {
  tmpHome = mkdtempSync(join(tmpdir(), 'cnk-h3h7-'))
  process.env.CNK_HOME = tmpHome
  store._resetForTests()
  _resetTerminalEmittedForTests()
  await bootStores()
})

afterEach(async () => {
  vi.restoreAllMocks()
  await closeStores()
  rmSync(tmpHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function readJsonl(subagentId: string): StoredEvent[] {
  const path = join(tmpHome, 'subagents', `${subagentId}.jsonl`)
  const raw = readFileSync(path, 'utf8')
  return raw
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as StoredEvent)
}

const TERMINAL_TYPES = new Set(['done', 'error', 'agent_init_failed'])

function countTerminals(events: StoredEvent[]): number {
  return events.filter((e) => TERMINAL_TYPES.has(e.event.type)).length
}

// ---------------------------------------------------------------------------
// H3: aborter must not leak when first appendEvent throws
// ---------------------------------------------------------------------------

describe('H3: aborter deregistered on init appendEvent failure', () => {
  it('H3a: appendEvent ENOSPC → deregisterAborter called, no stale aborter', () => {
    const deregSpy = vi.spyOn(store, 'deregisterAborter')
    vi.spyOn(store, 'appendEvent').mockImplementationOnce(() => {
      throw new Error('ENOSPC: no space left on device, write')
    })

    expect(() => dispatch({ intent: 'test', agent: 'mock', notify: makeNotifyForTest(tmpHome, '-h3a') })).toThrow('ENOSPC')
    expect(deregSpy).toHaveBeenCalledOnce()
  })

  it('H3b: appendEvent EPERM (mkdirSync failure) → deregisterAborter called', () => {
    const deregSpy = vi.spyOn(store, 'deregisterAborter')
    vi.spyOn(store, 'appendEvent').mockImplementationOnce(() => {
      const err: NodeJS.ErrnoException = new Error(
        'EPERM: operation not permitted, mkdir',
      )
      err.code = 'EPERM'
      throw err
    })

    expect(() => dispatch({ intent: 'test', agent: 'mock', notify: makeNotifyForTest(tmpHome, '-h3b') })).toThrow()
    expect(deregSpy).toHaveBeenCalledOnce()
  })
})

// ---------------------------------------------------------------------------
// H7: exactly one terminal event in JSONL per subagent
// ---------------------------------------------------------------------------

describe('H7: exactly one terminal event regardless of cancel timing', () => {
  it('H7a: cancel mid-run → exactly 1 terminal event in JSONL', async () => {
    const { subagentId } = dispatch({
      intent: 'test',
      agent: 'mock',
      notify: makeNotifyForTest(tmpHome, '-h7a'),
      // delayMs ensures the adapter is mid-stream when cancel() fires
      _adapterOptions: { mock: { delayMs: 100 } },
    })

    // Wait until the adapter is in the middle of its first delay, then cancel
    await new Promise((r) => setTimeout(r, 30))
    cancel({ subagentId })

    // Wait for the pump to fully unwind (abort clears timers → microtasks drain)
    await new Promise((r) => setTimeout(r, 1000))

    expect(countTerminals(readJsonl(subagentId))).toBe(1)
  })

  it('H7b: natural completion → exactly 1 terminal event in JSONL', async () => {
    const { subagentId } = dispatch({
      intent: 'test',
      agent: 'mock',
      notify: makeNotifyForTest(tmpHome, '-h7b'),
      _adapterOptions: { mock: { events: [{ type: 'done', summary: 'all good' }] } },
    })

    // No cancel — let adapter run to completion
    await new Promise((r) => setTimeout(r, 1000))

    expect(countTerminals(readJsonl(subagentId))).toBe(1)
  })

  it('H7c: cancel before adapter emits init → exactly 1 terminal event in JSONL', async () => {
    const { subagentId } = dispatch({
      intent: 'test',
      agent: 'mock',
      notify: makeNotifyForTest(tmpHome, '-h7c'),
      // delayMs keeps the adapter in its first wait so cancel wins the race
      _adapterOptions: { mock: { delayMs: 100 } },
    })

    // Cancel synchronously — pump has not executed any adapter iteration yet
    cancel({ subagentId })

    // Allow pump microtasks to settle (abort signal fires synchronously,
    // so all remaining generator steps complete before the next timer tick)
    await new Promise((r) => setTimeout(r, 30))

    expect(countTerminals(readJsonl(subagentId))).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// fix-list r24-r27 cancel.ts:37/38 (CRIT, seen 7×):
// _markTerminalEmitted must NOT be claimed before appendEvent succeeds.
// If appendEvent throws (ENOSPC/EPERM) the slot stays free so the dispatch
// pump can still write its own terminal — otherwise tail polls forever.
// ---------------------------------------------------------------------------

describe('cancel: terminal slot rolled back on appendEvent failure', () => {
  it('appendEvent throws → terminal slot is NOT claimed (pump can recover)', async () => {
    const { subagentId } = dispatch({
      intent: 'test',
      agent: 'mock',
      notify: makeNotifyForTest(tmpHome, '-cancel-slot'),
      _adapterOptions: { mock: { delayMs: 100 } },
    })

    // First appendEvent (init) already succeeded inside dispatch().
    // Mock the NEXT appendEvent (cancel-side terminal write) to fail.
    vi.spyOn(store, 'appendEvent').mockImplementationOnce(() => {
      const err: NodeJS.ErrnoException = new Error('ENOSPC: no space left')
      err.code = 'ENOSPC'
      throw err
    })

    expect(() => cancel({ subagentId })).toThrow('ENOSPC')

    // CRIT: slot must be free so the dispatch pump can write its own terminal.
    expect(_hasTerminalEmitted(subagentId)).toBe(false)

    // Let the pump unwind so test cleanup is clean.
    await new Promise((r) => setTimeout(r, 50))
  })
})

// ---------------------------------------------------------------------------
// fix-list r24-r27 cancel.ts:47 (MED, seen 2×):
// deregisterAborter must run BEFORE ac.abort(); otherwise synchronous abort
// listeners that read getAborter() see a stale registration.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// fix-list r24-r27 dispatch.ts:128/113 (CRIT/HIGH):
// After cancel writes a terminal at id=N, the in-flight adapter's still-
// streaming non-terminal events (message, tool_call, etc.) must NOT be
// appended at id=N+1 — that violates the "terminal is the last event"
// invariant and can cause tail() to misreport state.
// ---------------------------------------------------------------------------

describe('dispatch: pump skips non-terminal events after cancel-side terminal', () => {
  it('post-cancel non-terminal events are NOT appended past terminal', async () => {
    const { subagentId } = dispatch({
      intent: 'test',
      agent: 'mock',
      notify: makeNotifyForTest(tmpHome, '-post-cancel'),
      _adapterOptions: {
        mock: {
          delayMs: 30,
          ignoreAbort: true,
          events: [
            { type: 'agent_init_started' },
            { type: 'agent_init_ok' },
            { type: 'message', text: 'pre-cancel' },
            { type: 'message', text: 'post-cancel-1' },
            { type: 'message', text: 'post-cancel-2' },
            { type: 'message', text: 'post-cancel-3' },
            { type: 'done', summary: '' },
          ],
        },
      },
    })

    // Wait until init+pre-cancel emitted, then cancel.
    await new Promise((r) => setTimeout(r, 100))
    cancel({ subagentId })

    // Let the still-running mock continue yielding for a while.
    await new Promise((r) => setTimeout(r, 1000))

    const events = readJsonl(subagentId)
    const terminalIdx = events.findIndex((e) => TERMINAL_TYPES.has(e.event.type))
    expect(terminalIdx).toBeGreaterThanOrEqual(0)
    // Nothing must come after the terminal event.
    expect(events.slice(terminalIdx + 1)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// fix-list r24-r27 dispatch.ts:43 (HIGH, seen 5×):
// _terminalEmitted Set must not grow unboundedly. After CAP+N additions,
// the size stays at CAP and the oldest entries are evicted.
// ---------------------------------------------------------------------------

describe('dispatch: _terminalEmitted set is bounded', () => {
  function uuid(n: number): string {
    const hex = n.toString(16).padStart(8, '0')
    return `${hex}-2222-4222-8222-222222222222`
  }

  it('size stays at cap after CAP+N adds; oldest evicted', () => {
    const cap = _TERMINAL_EMITTED_CAP_FOR_TESTS
    const oldest = uuid(0)
    _markTerminalEmitted(oldest)
    expect(_hasTerminalEmitted(oldest)).toBe(true)

    // Fill past the cap.
    for (let i = 1; i < cap + 5; i++) {
      _markTerminalEmitted(uuid(i))
    }

    expect(_terminalEmittedSizeForTests()).toBeLessThanOrEqual(cap)
    expect(_hasTerminalEmitted(oldest)).toBe(false)
    // The most-recent entry must still be present.
    expect(_hasTerminalEmitted(uuid(cap + 4))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// L45 (race-28): cancel() returns same shape for two distinct no-aborter cases:
//   1. subagent already terminal (aborter deregistered by dispatch finally block)
//   2. subagent ID never existed (typo / race / deleted state)
// These must be distinguishable via cause:'terminal'|'unknown' so callers can
// tell "already finished" from "never existed".
//
// Note: _hasTerminalEmitted is bounded (CAP entries). Very old terminals may be
// evicted, yielding cause:'unknown' as a false negative — acceptable window.
// ---------------------------------------------------------------------------

describe('cancel: cause field distinguishes terminal vs unknown-id', () => {
  it('never-existed subagentId returns ok=false alreadyTerminal=true cause=unknown', () => {
    const neverExisted = '12345678-1234-4234-8234-123456789abc'
    const result = cancel({ subagentId: neverExisted })
    expect(result).toEqual({ ok: false, alreadyTerminal: true, cause: 'unknown' })
  })

  it('already-terminal subagentId returns ok=false alreadyTerminal=true cause=terminal', async () => {
    const { subagentId } = dispatch({
      intent: 'test',
      agent: 'mock',
      notify: makeNotifyForTest(tmpHome, '-cause'),
      _adapterOptions: { mock: { events: [{ type: 'done', summary: 'ok' }] } },
    })
    // Wait for natural completion so dispatch finally-block deregisters aborter
    await new Promise((r) => setTimeout(r, 1000))

    const result = cancel({ subagentId })
    expect(result).toEqual({ ok: false, alreadyTerminal: true, cause: 'terminal' })
  })
})

describe('cancel: deregister-before-abort ordering', () => {
  it('synchronous abort listener observes deregistered aborter', async () => {
    const { subagentId } = dispatch({
      intent: 'test',
      agent: 'mock',
      notify: makeNotifyForTest(tmpHome, '-deregister'),
      _adapterOptions: { mock: { delayMs: 100 } },
    })

    const ac = store.getAborter(subagentId)
    expect(ac).toBeDefined()

    let observed: unknown = 'unset'
    ac!.signal.addEventListener('abort', () => {
      observed = store.getAborter(subagentId)
    })

    cancel({ subagentId })

    expect(observed).toBeUndefined()

    await new Promise((r) => setTimeout(r, 50))
  })
})

// ---------------------------------------------------------------------------
// race-28 🔴 L154-155: _markTerminalEmitted called BEFORE appendEvent in the
// terminal branch of the dispatch pump. If appendEvent throws, the slot is
// marked true but no terminal exists in JSONL → tail polls forever.
// Fix: call appendEvent first; only mark on success; rollback on throw.
// ---------------------------------------------------------------------------

describe('dispatch pump: terminal mark rolled back when appendEvent throws (race-28 L154)', () => {
  it('appendEvent throw on terminal event → rollback allows error-handler to write synthetic terminal', async () => {
    // Dispatch FIRST (so subagent_started appendEvent completes before any mock).
    const { subagentId } = dispatch({
      intent: 'test',
      agent: 'mock',
      notify: makeNotifyForTest(tmpHome, '-race28-l154'),
      _adapterOptions: {
        mock: {
          events: [{ type: 'done', summary: 'ok' }],
          delayMs: 60,
        },
      },
    })

    // NOW install the spy — only pump-time appendEvent calls are intercepted.
    // Strategy:
    //   Call 1 (for THIS subagent) = terminal 'done' write in pump → throw → rollback mark → re-throw to outer catch
    //   Call 2 (for THIS subagent) = synthetic 'error' write in outer catch → succeed (originalAppend)
    // NOTE: scope by subagentId so stale pumps from earlier tests (which run
    //   concurrently in JS microtask queue) don't consume the mock's first slot.
    const originalAppend = store.appendEvent.bind(store)
    let thisSubCallCount = 0
    vi.spyOn(store, 'appendEvent').mockImplementation((...args: Parameters<typeof store.appendEvent>) => {
      const [id] = args
      if (id !== subagentId) {
        // Stale pump from a previous test — pass through to real implementation.
        return originalAppend(...args)
      }
      thisSubCallCount++
      if (thisSubCallCount === 1) {
        // Terminal 'done' write — simulate transient disk failure
        throw new Error('ENOSPC: transient disk full on done write')
      }
      // Subsequent calls (synthetic error terminal) — use real implementation
      vi.restoreAllMocks()
      return store.appendEvent(...args)
    })

    // Wait for pump to fully settle
    await new Promise((r) => setTimeout(r, 250))

    // After error handler wrote synthetic terminal, mark must be true
    expect(_hasTerminalEmitted(subagentId)).toBe(true)
    // Exactly one terminal event must exist in JSONL (written by error handler)
    const events = readJsonl(subagentId)
    expect(countTerminals(events)).toBe(1)
    // The terminal must be the synthetic 'error' (not 'done' which failed)
    const terminal = events.find((e) => TERMINAL_TYPES.has(e.event.type))
    expect(terminal?.event.type).toBe('error')
  })
})

// ---------------------------------------------------------------------------
// race-28 🟡 L59-66: FIFO eviction uses iterator across concurrent deletes.
// Iterator position after delete is implementation-defined — some entries may
// survive above the cap. Snapshot via Array.from(set) BEFORE the delete loop.
// Verify: after exactly CAP+1 adds the oldest is evicted and size == CAP.
// ---------------------------------------------------------------------------

describe('dispatch: FIFO eviction snapshot-before-delete (race-28 L59)', () => {
  function uuidN(n: number): string {
    const hex = n.toString(16).padStart(8, '0')
    return `${hex}-3333-4333-8333-333333333333`
  }

  it('adding CAP+1 entries evicts exactly the oldest, size stays at CAP', () => {
    const cap = _TERMINAL_EMITTED_CAP_FOR_TESTS
    // Fill exactly to cap
    for (let i = 0; i < cap; i++) {
      _markTerminalEmitted(uuidN(i))
    }
    expect(_terminalEmittedSizeForTests()).toBe(cap)

    // Add one more — triggers eviction
    _markTerminalEmitted(uuidN(cap))

    expect(_terminalEmittedSizeForTests()).toBe(cap)
    // Oldest (0) must be gone
    expect(_hasTerminalEmitted(uuidN(0))).toBe(false)
    // Second-oldest (1) must be gone too (we evict to get back to cap)
    // Newest must still be present
    expect(_hasTerminalEmitted(uuidN(cap))).toBe(true)
  })

  it('adding CAP+10 entries: size <= cap, 10 oldest evicted', () => {
    const cap = _TERMINAL_EMITTED_CAP_FOR_TESTS
    for (let i = 0; i < cap; i++) {
      _markTerminalEmitted(uuidN(i))
    }
    // Add 10 more
    for (let i = cap; i < cap + 10; i++) {
      _markTerminalEmitted(uuidN(i))
    }
    expect(_terminalEmittedSizeForTests()).toBeLessThanOrEqual(cap)
    // First 10 oldest must be evicted
    for (let i = 0; i < 10; i++) {
      expect(_hasTerminalEmitted(uuidN(i))).toBe(false)
    }
    expect(_hasTerminalEmitted(uuidN(cap + 9))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// race-28 🟡 L165: non-terminal appendEvent throw silently drops event.
// Fix: log dropped event id+type+subagentId via console.error.
// ---------------------------------------------------------------------------

describe('dispatch pump: non-terminal appendEvent throw logs dropped event (race-28 L165)', () => {
  it('appendEvent throws on non-terminal event → console.error called with subagentId+type', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    // Install appendEvent mock BEFORE dispatch so pump picks it up.
    // Throw specifically when the event type is 'message' so stale pumps
    // from earlier tests (running in the JS microtask queue) don't accidentally
    // consume the "first throw" slot and confuse the call-count logic.
    const origAppend = store.appendEvent.bind(store)
    let messageThrown = false
    vi.spyOn(store, 'appendEvent').mockImplementation((...args: Parameters<typeof store.appendEvent>) => {
      const event = args[1]
      if (!messageThrown && event && (event as { type?: string }).type === 'message') {
        messageThrown = true
        // This is the non-terminal 'message' event write — simulate failure
        throw new Error('ENOSPC: disk full on message write')
      }
      return origAppend(...args)
    })

    const { subagentId } = dispatch({
      intent: 'test',
      agent: 'mock',
      notify: makeNotifyForTest(tmpHome, '-race28-l165'),
      _adapterOptions: {
        mock: {
          events: [
            { type: 'message', text: 'hello' },
            { type: 'done', summary: 'finished' },
          ],
          delayMs: 30,
        },
      },
    })

    await new Promise((r) => setTimeout(r, 1500))

    // Must log the dropped event with subagentId and event type info
    const calls = consoleError.mock.calls
    const droppedCall = calls.find(
      (c) => String(c[0]).toLowerCase().includes('drop') || String(c[0]).toLowerCase().includes('non-terminal'),
    )
    expect(droppedCall).toBeDefined()
    // Second arg is object {subagentId, eventType} — check it directly
    const infoArg = droppedCall![1] as Record<string, unknown>
    expect(infoArg).toMatchObject({ subagentId, eventType: 'message' })
  })
})

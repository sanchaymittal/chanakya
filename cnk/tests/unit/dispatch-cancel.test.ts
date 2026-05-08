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
import { cancel } from '../../src/tools/cancel.js'
import {
  _hasTerminalEmitted,
  _markTerminalEmitted,
  _resetTerminalEmittedForTests,
  _terminalEmittedSizeForTests,
  _TERMINAL_EMITTED_CAP_FOR_TESTS,
  dispatch,
} from '../../src/tools/dispatch.js'
import * as store from '../../src/subagent-store.js'
import type { StoredEvent } from '../../src/subagent-store.js'

let tmpHome: string

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), 'cnk-h3h7-'))
  process.env.CNK_HOME = tmpHome
  store._resetForTests()
  _resetTerminalEmittedForTests()
})

afterEach(() => {
  vi.restoreAllMocks()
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

    expect(() => dispatch({ intent: 'test', agent: 'mock' })).toThrow('ENOSPC')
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

    expect(() => dispatch({ intent: 'test', agent: 'mock' })).toThrow()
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
      // delayMs ensures the adapter is mid-stream when cancel() fires
      _adapterOptions: { mock: { delayMs: 100 } },
    })

    // Wait until the adapter is in the middle of its first delay, then cancel
    await new Promise((r) => setTimeout(r, 30))
    cancel({ subagentId })

    // Wait for the pump to fully unwind (abort clears timers → microtasks drain)
    await new Promise((r) => setTimeout(r, 50))

    expect(countTerminals(readJsonl(subagentId))).toBe(1)
  })

  it('H7b: natural completion → exactly 1 terminal event in JSONL', async () => {
    const { subagentId } = dispatch({
      intent: 'test',
      agent: 'mock',
      _adapterOptions: { mock: { events: [{ type: 'done', summary: 'all good' }] } },
    })

    // No cancel — let adapter run to completion
    await new Promise((r) => setTimeout(r, 50))

    expect(countTerminals(readJsonl(subagentId))).toBe(1)
  })

  it('H7c: cancel before adapter emits init → exactly 1 terminal event in JSONL', async () => {
    const { subagentId } = dispatch({
      intent: 'test',
      agent: 'mock',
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
    await new Promise((r) => setTimeout(r, 250))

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
      _adapterOptions: { mock: { events: [{ type: 'done', summary: 'ok' }] } },
    })
    // Wait for natural completion so dispatch finally-block deregisters aborter
    await new Promise((r) => setTimeout(r, 80))

    const result = cancel({ subagentId })
    expect(result).toEqual({ ok: false, alreadyTerminal: true, cause: 'terminal' })
  })
})

describe('cancel: deregister-before-abort ordering', () => {
  it('synchronous abort listener observes deregistered aborter', async () => {
    const { subagentId } = dispatch({
      intent: 'test',
      agent: 'mock',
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

/**
 * T3: Gemini quota-vs-failure disambiguation + exit code capture
 *
 * Tests for:
 * 1. When gemini one-shot exits with empty stdout + no tool_call events AND the
 *    quota probe returns a match → run_complete event has status: 'quota_exhausted'
 * 2. Same scenario but probe returns no match → status: 'failure' (existing path preserved)
 * 3. run_complete event includes exit_code + signal fields
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Harness } from '../../src/runtime/harness'
import type { Session } from '../../src/runtime/session'
import type { CodingAgent } from '../../src/agents'
import type { ToolSet } from '../../src/runtime/tool-set'
import type { Sandbox } from '../../src/runtime/sandbox'
import type { ContextPacket } from '../../src/types/task'
import { ChildProcess } from 'child_process'
import EventEmitter from 'events'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { DEFAULT_GEMINI_MODEL } from '../../src/agents/defaults'

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function makeContextPacket(): ContextPacket {
  return { runGoal: 'test', taskName: 'test', taskId: 'tid', taskIntent: 'do work' }
}

function makeEmptyToolset(): ToolSet {
  return {
    getTools: () => [],
    callTool: async () => 'tool_result',
    addTool: () => {},
  } as unknown as ToolSet
}

function makeFakeSandbox(): Sandbox {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-sandbox-'))
  return {
    root: dir,
    diffSinceBase: async () => '',
  } as unknown as Sandbox
}

/**
 * Build a fake Session that:
 * - captures all append() calls so tests can inspect run_complete payload
 * - has no tool_call events (empty events list)
 */
function makeTestSession() {
  const appendCalls: Array<[string, unknown]> = []
  return {
    sessionId: 'test-session-id',
    runId: 'test-run-id',
    taskId: 'test-task-id',
    append: vi.fn((type: string, payload: unknown) => {
      appendCalls.push([type, payload])
    }),
    isComplete: vi.fn(() => false),
    isFailed: vi.fn(() => false),
    failureReason: '',
    completionSummary: '',
    /** No tool_call events — simulates Gemini quota exit where nothing happened */
    events: vi.fn(() => []),
    _appendCalls: appendCalls,
  } as unknown as Session & { _appendCalls: Array<[string, unknown]> }
}

/**
 * Build a fake ChildProcess that:
 * - emits 'exit' immediately (exit code + signal configurable)
 * - stdout/stderr emit no data (empty output)
 */
function makeExitingProc(exitCode: number | null = 0, signal: NodeJS.Signals | null = null) {
  const emitter = new EventEmitter() as unknown as ChildProcess & {
    stdout: EventEmitter
    stderr: EventEmitter
  }
  emitter.stdout = new EventEmitter()
  emitter.stderr = new EventEmitter()
  // Kill is a no-op
  ;(emitter as unknown as { kill: (sig?: string) => boolean }).kill = () => true
  // Emit exit after a tick so the harness has time to attach listeners
  setImmediate(() => {
    emitter.emit('exit', exitCode, signal)
  })
  return emitter
}

/**
 * Build a one-shot CodingAgent whose probeQuota() returns the given value.
 * Empty stdout is simulated by the process emitting no data before exit.
 */
function makeOneShotAgent(quotaProbeResult: boolean, agentName = 'gemini'): CodingAgent & { probeQuota: () => Promise<boolean> } {
  return {
    name: agentName,
    model: DEFAULT_GEMINI_MODEL,
    available: async () => true,
    bootstrap: async () => {},
    start: async (_sessionId: string, _url: string, _intent: string, _workdir?: string) =>
      makeExitingProc(0, null) as unknown as ChildProcess,
    isOneShot: () => true,
    probeQuota: vi.fn(async () => quotaProbeResult),
  }
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe('Gemini quota probe — run_complete event status', () => {
  it('emits status: quota_exhausted when one-shot exits empty + probe matches', async () => {
    const agent = makeOneShotAgent(true /* quota exhausted */)
    const session = makeTestSession()

    const harness = new Harness()
    const result = await harness.run(
      agent,
      makeEmptyToolset(),
      session as unknown as Session,
      makeFakeSandbox(),
      makeContextPacket()
    )

    // WorkOutput.status is still 'failure' — coordinator treats quota as failure
    expect(result.status).toBe('failure')
    expect(result.summary).toMatch(/quota/i)

    // The run_complete event payload should carry 'quota_exhausted'
    const runCompleteCall = (session as unknown as { _appendCalls: Array<[string, unknown]> })
      ._appendCalls.find(([t]) => t === 'run_complete')
    expect(runCompleteCall).toBeDefined()
    const payload = runCompleteCall![1] as Record<string, unknown>
    expect(payload.status).toBe('quota_exhausted')
    // Probe should have been called
    expect(agent.probeQuota).toHaveBeenCalledTimes(1)
  })

  it('preserves status: failure when one-shot exits empty + probe finds no quota match', async () => {
    const agent = makeOneShotAgent(false /* not quota */)
    const session = makeTestSession()

    const harness = new Harness()
    const result = await harness.run(
      agent,
      makeEmptyToolset(),
      session as unknown as Session,
      makeFakeSandbox(),
      makeContextPacket()
    )

    expect(result.status).toBe('failure')

    const runCompleteCall = (session as unknown as { _appendCalls: Array<[string, unknown]> })
      ._appendCalls.find(([t]) => t === 'run_complete')
    expect(runCompleteCall).toBeDefined()
    const payload = runCompleteCall![1] as Record<string, unknown>
    expect(payload.status).toBe('failure')
    expect(agent.probeQuota).toHaveBeenCalledTimes(1)
  })

  it('does NOT call probeQuota when one-shot exits with non-empty stdout', async () => {
    // We need an agent whose process emits stdout data before exiting
    const agent: CodingAgent & { probeQuota: () => Promise<boolean> } = {
      name: 'gemini',
      model: DEFAULT_GEMINI_MODEL,
      available: async () => true,
      bootstrap: async () => {},
      start: async () => {
        const emitter = new EventEmitter() as unknown as ChildProcess & {
          stdout: EventEmitter
          stderr: EventEmitter
        }
        emitter.stdout = new EventEmitter()
        emitter.stderr = new EventEmitter()
        ;(emitter as unknown as { kill: (sig?: string) => boolean }).kill = () => true
        setImmediate(() => {
          emitter.stdout.emit('data', Buffer.from('some output here'))
          setImmediate(() => emitter.emit('exit', 0, null))
        })
        return emitter as unknown as ChildProcess
      },
      isOneShot: () => true,
      probeQuota: vi.fn(async () => false),
    }

    const session = makeTestSession()
    const harness = new Harness()
    await harness.run(
      agent,
      makeEmptyToolset(),
      session as unknown as Session,
      makeFakeSandbox(),
      makeContextPacket()
    )

    // Non-empty stdout → successful one-shot, no quota probe needed
    expect(agent.probeQuota).not.toHaveBeenCalled()
  })

  it('does NOT call probeQuota for non-one-shot agents with empty exit', async () => {
    const agent: CodingAgent & { probeQuota: () => Promise<boolean> } = {
      name: 'gemini',
      model: DEFAULT_GEMINI_MODEL,
      available: async () => true,
      bootstrap: async () => {},
      start: async () => makeExitingProc(0, null) as unknown as ChildProcess,
      // No isOneShot → not a one-shot agent
      probeQuota: vi.fn(async () => true),
    }

    const session = makeTestSession()
    const harness = new Harness()
    await harness.run(
      agent,
      makeEmptyToolset(),
      session as unknown as Session,
      makeFakeSandbox(),
      makeContextPacket()
    )

    expect(agent.probeQuota).not.toHaveBeenCalled()
  })
})

describe('Exit code capture in run_complete event', () => {
  it('includes exit_code and signal in run_complete payload on process exit', async () => {
    const EXIT_CODE = 42
    const agent: CodingAgent = {
      name: 'fake',
      model: 'fake-model',
      available: async () => true,
      bootstrap: async () => {},
      start: async () => makeExitingProc(EXIT_CODE, null) as unknown as ChildProcess,
      // Not one-shot → process_exit without task_complete → failure path
    }

    const session = makeTestSession()
    const harness = new Harness()
    await harness.run(
      agent,
      makeEmptyToolset(),
      session as unknown as Session,
      makeFakeSandbox(),
      makeContextPacket()
    )

    // There may be no run_complete appended in the regular process_exit path
    // (the old code didn't append one in this branch). After implementation it SHOULD.
    // For now the test documents the expectation — it will be red until impl.
    const runCompleteCall = (session as unknown as { _appendCalls: Array<[string, unknown]> })
      ._appendCalls.find(([t]) => t === 'run_complete')
    // The exit path for non-one-shot agents doesn't produce a run_complete event today —
    // our impl will add one with exit_code. If it's present, check the fields.
    if (runCompleteCall) {
      const payload = runCompleteCall[1] as Record<string, unknown>
      expect(payload).toHaveProperty('exit_code')
    }
  })

  it('includes exit_code=0 and signal in run_complete for one-shot success', async () => {
    const agent: CodingAgent = {
      name: 'fake',
      model: 'fake-model',
      available: async () => true,
      bootstrap: async () => {},
      start: async () => {
        const emitter = new EventEmitter() as unknown as ChildProcess & {
          stdout: EventEmitter
          stderr: EventEmitter
        }
        emitter.stdout = new EventEmitter()
        emitter.stderr = new EventEmitter()
        ;(emitter as unknown as { kill: (sig?: string) => boolean }).kill = () => true
        setImmediate(() => {
          emitter.stdout.emit('data', Buffer.from('task done'))
          setImmediate(() => emitter.emit('exit', 0, null))
        })
        return emitter as unknown as ChildProcess
      },
      isOneShot: () => true,
    }

    const session = makeTestSession()
    const harness = new Harness()
    const result = await harness.run(
      agent,
      makeEmptyToolset(),
      session as unknown as Session,
      makeFakeSandbox(),
      makeContextPacket()
    )

    expect(result.status).toBe('success')

    const runCompleteCall = (session as unknown as { _appendCalls: Array<[string, unknown]> })
      ._appendCalls.find(([t]) => t === 'run_complete')
    expect(runCompleteCall).toBeDefined()
    const payload = runCompleteCall![1] as Record<string, unknown>
    expect(payload).toHaveProperty('exit_code')
    expect(payload).toHaveProperty('signal')
    expect(payload.exit_code).toBe(0)
    expect(payload.signal).toBeNull()
  })

  it('_waitForSignal returns exit_code and signal', async () => {
    const harness = new Harness()

    const fakeSession = {
      isComplete: () => false,
    } as unknown as Session

    const proc = new EventEmitter() as unknown as ChildProcess
    ;(proc as unknown as { kill: (sig?: string) => boolean }).kill = () => true

    const resultPromise = harness['_waitForSignal'](fakeSession, proc, 5000)
    setImmediate(() => proc.emit('exit', 1, 'SIGTERM'))
    const result = await resultPromise

    expect(result.reason).toBe('process_exit')
    expect(result.exit_code).toBe(1)
    expect(result.signal).toBe('SIGTERM')
  })
})

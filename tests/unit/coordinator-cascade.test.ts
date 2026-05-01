/**
 * Tests for M.1 + M.2 + M.3 cascade overhaul (fix/p39-m1m2m3-cascade-overhaul).
 *
 * 1. Configurable timeout: env var override is honored, defaults are correct.
 * 2. Idle watchdog: agent with no tool_call for > idle threshold is killed;
 *    agent with regular tool_calls is not.
 * 3. Implicit completion: agent exits with pushed feature branch + PR URL in stdout
 *    → task_complete:implicit emitted with correct summary.
 * 4. Salvage: agent times out with uncommitted worktree changes → orchestrator
 *    commits + pushes + emits task_complete:salvaged, does NOT spawn fallback agent.
 * 5. Cascade fallthrough: agent times out with TRULY empty worktree (no commits,
 *    no changes) → fallback agent IS spawned (current behavior preserved).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Harness, DEFAULT_AGENT_TIMEOUT_MS, DEFAULT_AGENT_IDLE_TIMEOUT_MS } from '../../src/runtime/harness'
import { Sandbox as SandboxClass } from '../../src/runtime/sandbox'
import { dispatchOneTask } from '../../src/core/dispatch-one-task'
import { execFileSync } from 'child_process'
import type { CodingAgent } from '../../src/agents/index'
import type { Session } from '../../src/runtime/session'
import type { Sandbox } from '../../src/runtime/sandbox'
import type { ToolSet } from '../../src/runtime/tool-set'
import type { SessionEvent } from '../../src/runtime/session'
import { EventEmitter } from 'events'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'

// M.12 regression tests use this as the "current repo" PR URL prefix.
const CURRENT_REPO_PR_PREFIX = 'https://github.com/sanchaymittal/chanakya/pull/'
// Foreign-repo URL that appears in test fixtures (the B.6 disaster source).
const FOREIGN_REPO_PR_URL = 'https://github.com/org/repo/pull/42'

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function makeFakeToolSet(): ToolSet {
  return {
    definitions: () => [],
    execute: async () => '{}',
    getTools: () => [],
    callTool: async () => 'result',
    addTool: () => {},
  } as unknown as ToolSet
}

function makeSandboxDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-cascade-'))
}

function makeSandbox(overrides: Partial<{
  hasCommitsBeyondBase: () => boolean
  hasUncommittedChanges: () => boolean
  remoteBranchUrl: () => string | null
  diffSinceBase: () => Promise<string>
  commitAll: (msg: string) => Promise<void>
  commitAllowlisted: (paths: string[], msg: string) => void
  push: () => Promise<void>
  createPR: (title: string, body: string, branch?: string) => Promise<string>
  remove: () => Promise<void>
}> = {}): Sandbox {
  const dir = makeSandboxDir()
  return {
    root: dir,
    branch: 'chanakya/run1/task1',
    hasCommitsBeyondBase: vi.fn().mockReturnValue(false),
    hasUncommittedChanges: vi.fn().mockReturnValue(false),
    remoteBranchUrl: vi.fn().mockReturnValue(null),
    diffSinceBase: vi.fn().mockResolvedValue(''),
    commitAll: vi.fn().mockResolvedValue(undefined),
    commitAllowlisted: vi.fn().mockReturnValue(undefined),
    push: vi.fn().mockResolvedValue(undefined),
    createPR: vi.fn().mockResolvedValue('https://github.com/sanchaymittal/chanakya/pull/42'),
    remove: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as Sandbox
}

function makeSessionWithEvents(events: SessionEvent[] = []): Session {
  const appended: Array<{ type: string; payload: unknown }> = []
  let complete = false
  let summary = ''

  return {
    sessionId: 'run1:task1',
    runId: 'run1',
    taskId: 'task1',
    append: (type: string, payload: unknown) => {
      appended.push({ type, payload })
      if (type === 'task_complete') {
        complete = true
        summary = (payload as { summary?: string })?.summary ?? ''
      }
    },
    markComplete: (s: string) => { complete = true; summary = s },
    markFailed: () => { complete = true },
    isComplete: () => complete,
    isFailed: () => false,
    get completionSummary() { return summary },
    get failureReason() { return '' },
    events: () => [...events, ...appended.map(e => ({
      runId: 'run1',
      threadId: 'task1',
      taskId: 'task1',
      type: e.type,
      payload: e.payload,
      ts: new Date().toISOString(),
      schema_version: 1,
    }))],
    _appended: appended,
  } as unknown as Session
}

function makeAgentThatHangs(): CodingAgent {
  return {
    name: 'claude-code', // CI-allow-literal
    model: 'claude-sonnet-4-6', // CI-allow-literal
    available: async () => true,
    bootstrap: async () => {},
    start: async () => {
      const proc = new EventEmitter() as any
      proc.stderr = new EventEmitter()
      proc.stdout = new EventEmitter()
      proc.kill = () => {}
      return proc
    },
  }
}

function makeAgentThatExits(stdoutText = '', exitAfterMs = 50): CodingAgent {
  return {
    name: 'claude-code', // CI-allow-literal
    model: 'claude-sonnet-4-6', // CI-allow-literal
    available: async () => true,
    bootstrap: async () => {},
    start: async () => {
      const proc = new EventEmitter() as any
      proc.stderr = new EventEmitter()
      proc.stdout = new EventEmitter()
      proc.kill = () => {}
      setTimeout(() => {
        if (stdoutText) proc.stdout.emit('data', Buffer.from(stdoutText))
        proc.emit('exit', 0, null)
      }, exitAfterMs)
      return proc
    },
  }
}

const CONTEXT = {
  runGoal: 'test',
  taskName: 'test-task',
  taskId: 'task1',
  taskIntent: 'do work',
}

// ---------------------------------------------------------------------------
// Test 1: Configurable timeout
// ---------------------------------------------------------------------------

describe('M.2 — configurable timeout via env vars', () => {
  it('DEFAULT_AGENT_TIMEOUT_MS is 600_000 (10 min)', () => {
    expect(DEFAULT_AGENT_TIMEOUT_MS).toBe(600_000)
  })

  it('DEFAULT_AGENT_IDLE_TIMEOUT_MS is 120_000 (2 min)', () => {
    expect(DEFAULT_AGENT_IDLE_TIMEOUT_MS).toBe(120_000)
  })

  it('CHANAKYA_AGENT_TIMEOUT_MS env var overrides per-attempt timeout in dispatchOneTask', async () => {
    const prev = process.env.CHANAKYA_AGENT_TIMEOUT_MS
    process.env.CHANAKYA_AGENT_TIMEOUT_MS = '5000'

    let capturedTimeoutMs: number | undefined
    const harnessMock = {
      run: vi.fn().mockImplementation(async (
        _agent: unknown,
        _toolset: unknown,
        _session: unknown,
        _sandbox: unknown,
        _ctx: unknown,
        timeoutMs: number
      ) => {
        capturedTimeoutMs = timeoutMs
        return { status: 'success', summary: 'done', artifacts: [] }
      }),
    }

    const sb = makeSandbox({
      diffSinceBase: vi.fn().mockResolvedValue('--- a\n+++ b\n'),
    })
    const sandboxFactory = vi.fn().mockResolvedValue(sb)
    const selectAgentMock = vi.fn().mockResolvedValue({
      name: 'claude-code', // CI-allow-literal
      model: 'claude-sonnet-4-6', // CI-allow-literal
      available: vi.fn().mockResolvedValue(true),
    })

    await dispatchOneTask({
      runId: 'r1', taskId: 't1', name: 'task', intent: 'do thing',
      agentType: 'auto', baseBranch: 'main',
      _harness: harnessMock as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: selectAgentMock as any,
    })

    expect(capturedTimeoutMs).toBe(5000)

    if (prev === undefined) delete process.env.CHANAKYA_AGENT_TIMEOUT_MS
    else process.env.CHANAKYA_AGENT_TIMEOUT_MS = prev
  })

  it('CHANAKYA_AGENT_IDLE_TIMEOUT_MS env var overrides idle timeout in dispatchOneTask', async () => {
    const prev = process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS
    process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS = '3000'

    let capturedIdleMs: number | undefined
    const harnessMock = {
      run: vi.fn().mockImplementation(async (
        _agent: unknown,
        _toolset: unknown,
        _session: unknown,
        _sandbox: unknown,
        _ctx: unknown,
        _timeoutMs: number,
        idleTimeoutMs: number
      ) => {
        capturedIdleMs = idleTimeoutMs
        return { status: 'success', summary: 'done', artifacts: [] }
      }),
    }

    const sb = makeSandbox({ diffSinceBase: vi.fn().mockResolvedValue('diff') })
    const sandboxFactory = vi.fn().mockResolvedValue(sb)
    const selectAgentMock = vi.fn().mockResolvedValue({
      name: 'claude-code', // CI-allow-literal
      model: 'claude-sonnet-4-6', // CI-allow-literal
    })

    await dispatchOneTask({
      runId: 'r1', taskId: 't2', name: 'task', intent: 'do thing',
      agentType: 'auto', baseBranch: 'main',
      _harness: harnessMock as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: selectAgentMock as any,
    })

    expect(capturedIdleMs).toBe(3000)

    if (prev === undefined) delete process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS
    else process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS = prev
  })
})

// ---------------------------------------------------------------------------
// Test 2: Idle watchdog
// ---------------------------------------------------------------------------

describe('M.2 — idle watchdog in Harness._waitForSignal', () => {
  it('returns idle_timeout when no tool_call events arrive within idle threshold', async () => {
    const harness = new Harness()
    const session = makeSessionWithEvents([]) // no tool_call events
    const proc = new EventEmitter() as any
    proc.kill = vi.fn()

    // Very short idle timeout (150ms) so the test runs fast.
    const result = await harness['_waitForSignal'](session as any, proc, 10_000, 150)

    expect(result.reason).toBe('idle_timeout')
    expect(proc.kill).toHaveBeenCalled()
  })

  it('does NOT fire idle_timeout when tool_call events keep arriving', async () => {
    const harness = new Harness()
    const events: SessionEvent[] = []
    let complete = false

    const session = {
      sessionId: 'run1:task1',
      runId: 'run1',
      taskId: 'task1',
      append: vi.fn(),
      isComplete: () => complete,
      isFailed: () => false,
      events: () => events,
    } as unknown as Session

    const proc = new EventEmitter() as any
    proc.kill = vi.fn()

    // Simulate tool_call events arriving every 60ms for 300ms,
    // with an idle threshold of 200ms. The watchdog should NOT fire.
    let elapsed = 0
    const emitInterval = setInterval(() => {
      elapsed += 60
      events.push({
        runId: 'run1',
        threadId: 'task1',
        taskId: 'task1',
        type: 'tool_call',
        payload: { tool: 'read_file' },
        ts: new Date().toISOString(),
        schema_version: 1,
      })
      if (elapsed >= 300) {
        clearInterval(emitInterval)
        complete = true // end via session complete
      }
    }, 60)

    const result = await harness['_waitForSignal'](session, proc, 10_000, 200)
    clearInterval(emitInterval)

    expect(result.reason).toBe('complete')
    expect(proc.kill).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// Test 3: Implicit completion detection
// ---------------------------------------------------------------------------

describe('M.1 — implicit completion detection', () => {
  it('emits task_complete:implicit when agent exits and stdout has a current-repo PR URL + commits', async () => {
    // M.12: inject a repoUrlPrefixFn so the sandbox tmp dir has a "current repo" prefix.
    const harness = new Harness({ repoUrlPrefixFn: () => CURRENT_REPO_PR_PREFIX })
    const prUrl = `${CURRENT_REPO_PR_PREFIX}99`
    const session = makeSessionWithEvents([]) as any
    const sandbox = makeSandbox({
      hasCommitsBeyondBase: () => true,
      diffSinceBase: vi.fn().mockResolvedValue('--- a\n+++ b\n'),
    })
    const agent = makeAgentThatExits(prUrl, 30)

    // Short timeout — the agent exits quickly (process_exit path without task_complete).
    const result = await harness.run(
      agent, makeFakeToolSet(), session, sandbox as any, CONTEXT, 5000, 4000
    )

    expect(result.status).toBe('success')
    expect(result.summary).toContain(prUrl)

    // Verify task_complete event with source:'implicit' was appended to session
    const appendedEvents = (session as any)._appended as Array<{ type: string; payload: unknown }>
    const taskCompleteEvent = appendedEvents.find(e => e.type === 'task_complete')
    expect(taskCompleteEvent).toBeDefined()
    expect((taskCompleteEvent?.payload as any)?.source).toBe('implicit')
    expect((taskCompleteEvent?.payload as any)?.prUrl).toBe(prUrl)
  })

  it('does NOT emit implicit when agent exits with only commits beyond base (no PR URL) — falls through to failure', async () => {
    // M.12: implicit-complete now requires BOTH commits AND a current-repo PR URL.
    // "Only commits" no longer triggers implicit — falls through to process_exit failure.
    const harness = new Harness({ repoUrlPrefixFn: () => CURRENT_REPO_PR_PREFIX })
    const session = makeSessionWithEvents([]) as any
    const sandbox = makeSandbox({
      hasCommitsBeyondBase: () => true,
      diffSinceBase: vi.fn().mockResolvedValue('some diff'),
    })
    const agent = makeAgentThatExits('agent finished writing code — no PR URL in stdout', 30)

    const result = await harness.run(
      agent, makeFakeToolSet(), session, sandbox as any, CONTEXT, 5000, 4000
    )

    // Under M.12, "only commits, no current-repo PR URL" → implicit-complete does NOT fire.
    // Falls through to process_exit failure path.
    expect(result.status).toBe('failure')

    const appendedEvents = (session as any)._appended as Array<{ type: string; payload: unknown }>
    const taskCompleteEvent = appendedEvents.find(e => e.type === 'task_complete')
    expect(taskCompleteEvent).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Test 4: Salvage cascaded work
// ---------------------------------------------------------------------------

describe('M.3 — salvage cascade work', () => {
  it('commits + pushes + opens PR when agent fails but has uncommitted changes; emits task_complete:salvaged; does not spawn fallback', async () => {
    const sb = makeSandbox({
      hasCommitsBeyondBase: vi.fn().mockReturnValue(false),
      hasUncommittedChanges: vi.fn().mockReturnValue(true),
      remoteBranchUrl: vi.fn().mockReturnValue(null),
      diffSinceBase: vi.fn().mockResolvedValue('--- a\n+++ b\n'),
      commitAll: vi.fn().mockResolvedValue(undefined),
      push: vi.fn().mockResolvedValue(undefined),
      createPR: vi.fn().mockResolvedValue('https://github.com/org/repo/pull/77'),
    })
    const sandboxFactory = vi.fn().mockResolvedValue(sb)

    const agent1 = { name: 'claude-code', model: 'claude-sonnet-4-6' } // CI-allow-literal
    const agent2 = { name: 'antigravity', model: 'antigravity-model' }
    const selectAgentMock = vi.fn()
      .mockResolvedValueOnce(agent1)
      .mockResolvedValueOnce(agent2)

    // Capture session append calls so we can verify the salvaged event.
    const appendedEvents: Array<{ type: string; payload: unknown }> = []
    const testSessionFactory = (_runId: string, _taskId: string) => ({
      sessionId: `${_runId}:${_taskId}`,
      runId: _runId,
      taskId: _taskId,
      threadId: _taskId,
      append: (type: string, payload: unknown) => { appendedEvents.push({ type, payload }) },
      markComplete: vi.fn(),
      markFailed: vi.fn(),
      isComplete: vi.fn().mockReturnValue(false),
      isFailed: vi.fn().mockReturnValue(false),
      completionSummary: '',
      failureReason: '',
      events: () => [],
    })

    const harnessMock = {
      run: vi.fn().mockResolvedValue({ status: 'failure', summary: 'agent failed', artifacts: [] }),
    }

    const result = await dispatchOneTask({
      runId: 'r1', taskId: 't1', name: 'my-task', intent: 'do thing',
      agentType: 'auto', baseBranch: 'main',
      _harness: harnessMock as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: selectAgentMock as any,
      _sessionFactory: testSessionFactory as any,
    })

    // Salvage succeeded — result should be success
    expect(result.status).toBe('success')
    expect(result.prUrl).toBe('https://github.com/org/repo/pull/77')
    expect(result.summary).toContain('salvaged')

    // commit + push + PR were called
    expect(sb.commitAll).toHaveBeenCalled()
    expect(sb.push).toHaveBeenCalled()
    expect(sb.createPR).toHaveBeenCalledWith(
      expect.stringContaining('salvaged'),
      expect.any(String)
    )

    // task_complete:salvaged event was emitted (M.3 explicit requirement)
    const salvageEvent = appendedEvents.find(e => e.type === 'task_complete')
    expect(salvageEvent).toBeDefined()
    expect((salvageEvent?.payload as any)?.source).toBe('salvaged')
    expect((salvageEvent?.payload as any)?.prUrl).toBe('https://github.com/org/repo/pull/77')

    // decisionChain entry says 'salvaged'
    expect(result.decisionChain![0].reason).toContain('salvaged')

    // Fallback agent (agent2) was NOT invoked — selectAgent called only once
    expect(selectAgentMock).toHaveBeenCalledTimes(1)
    expect(harnessMock.run).toHaveBeenCalledTimes(1)
  })

  it('pushes branch and opens PR when agent fails but has already committed (unpushed) changes; emits task_complete:salvaged', async () => {
    const sb = makeSandbox({
      hasCommitsBeyondBase: vi.fn().mockReturnValue(true),
      hasUncommittedChanges: vi.fn().mockReturnValue(false),
      remoteBranchUrl: vi.fn().mockReturnValue(null), // not yet pushed
      diffSinceBase: vi.fn().mockResolvedValue('diff'),
      commitAll: vi.fn().mockResolvedValue(undefined),
      push: vi.fn().mockResolvedValue(undefined),
      createPR: vi.fn().mockResolvedValue('https://github.com/org/repo/pull/88'),
    })
    const sandboxFactory = vi.fn().mockResolvedValue(sb)

    const appendedEvents: Array<{ type: string; payload: unknown }> = []
    const testSessionFactory = (_runId: string, _taskId: string) => ({
      sessionId: `${_runId}:${_taskId}`,
      runId: _runId,
      taskId: _taskId,
      threadId: _taskId,
      append: (type: string, payload: unknown) => { appendedEvents.push({ type, payload }) },
      markComplete: vi.fn(),
      markFailed: vi.fn(),
      isComplete: vi.fn().mockReturnValue(false),
      isFailed: vi.fn().mockReturnValue(false),
      completionSummary: '',
      failureReason: '',
      events: () => [],
    })

    const selectAgentMock = vi.fn().mockResolvedValue({ name: 'claude-code', model: 'claude-sonnet-4-6' }) // CI-allow-literal
    const harnessMock = {
      run: vi.fn().mockResolvedValue({ status: 'failure', summary: 'timed out', artifacts: [] }),
    }

    const result = await dispatchOneTask({
      runId: 'r1', taskId: 't2', name: 'my-task', intent: 'do thing',
      agentType: 'auto', baseBranch: 'main',
      _harness: harnessMock as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: selectAgentMock as any,
      _sessionFactory: testSessionFactory as any,
    })

    expect(result.status).toBe('success')
    expect(result.prUrl).toBe('https://github.com/org/repo/pull/88')
    // commitAll should NOT have been called (already committed)
    expect(sb.commitAll).not.toHaveBeenCalled()
    expect(sb.push).toHaveBeenCalled()
    expect(sb.createPR).toHaveBeenCalled()

    // task_complete:salvaged event was emitted
    const salvageEvent = appendedEvents.find(e => e.type === 'task_complete')
    expect(salvageEvent).toBeDefined()
    expect((salvageEvent?.payload as any)?.source).toBe('salvaged')
  })
})

// ---------------------------------------------------------------------------
// Test 5: Cascade fallthrough when worktree is truly empty
// ---------------------------------------------------------------------------

describe('M.3 — cascade fallthrough when worktree is empty', () => {
  it('spawns fallback agent when first agent fails and worktree has NO commits or changes', async () => {
    const sb1 = makeSandbox({
      hasCommitsBeyondBase: vi.fn().mockReturnValue(false),
      hasUncommittedChanges: vi.fn().mockReturnValue(false),
    })
    const sb2 = makeSandbox({
      hasCommitsBeyondBase: vi.fn().mockReturnValue(false),
      hasUncommittedChanges: vi.fn().mockReturnValue(false),
      diffSinceBase: vi.fn().mockResolvedValue('diff from agent2'),
    })
    const sandboxFactory = vi.fn()
      .mockResolvedValueOnce(sb1)
      .mockResolvedValueOnce(sb2)

    const agent1 = { name: 'claude-code', model: 'claude-sonnet-4-6' } // CI-allow-literal
    const agent2 = { name: 'antigravity', model: 'antigravity-model' }
    const selectAgentMock = vi.fn()
      .mockResolvedValueOnce(agent1)
      .mockResolvedValueOnce(agent2)

    const harnessMock = {
      run: vi.fn()
        .mockResolvedValueOnce({ status: 'failure', summary: 'agent1 failed', artifacts: [] })
        .mockResolvedValueOnce({ status: 'success', summary: 'agent2 succeeded', artifacts: [] }),
    }

    const result = await dispatchOneTask({
      runId: 'r1', taskId: 't3', name: 'task', intent: 'do thing',
      agentType: 'auto', baseBranch: 'main',
      _harness: harnessMock as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: selectAgentMock as any,
    })

    expect(result.status).toBe('success')
    // Both agents were tried
    expect(selectAgentMock).toHaveBeenCalledTimes(2)
    expect(harnessMock.run).toHaveBeenCalledTimes(2)
    // sb1 was removed (nothing to salvage)
    expect(sb1.remove).toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// M.12 + M.13 + M.14 — Regression tests for cascade-fix PR #255 bugs (B.6 disaster)
// ---------------------------------------------------------------------------

describe('M.12 — implicit-complete URL scoping (regression: B.6 disaster)', () => {
  it('does NOT fire when stdout contains only a foreign-repo URL (test-fixture placeholder)', async () => {
    // This is the exact B.6 failure: worker read coordinator-cascade.test.ts which contains
    // https://github.com/org/repo/pull/42. That URL must NOT trigger implicit-complete.
    const harness = new Harness({ repoUrlPrefixFn: () => CURRENT_REPO_PR_PREFIX })
    const session = makeSessionWithEvents([]) as any
    const sandbox = makeSandbox({
      hasCommitsBeyondBase: () => true, // worker has commits — but URL is foreign
    })
    // stdout contains the foreign placeholder URL from tests/unit/coordinator-cascade.test.ts
    const agent = makeAgentThatExits(FOREIGN_REPO_PR_URL, 30)

    const result = await harness.run(
      agent, makeFakeToolSet(), session, sandbox as any, CONTEXT, 5000, 4000
    )

    // Foreign URL → implicit-complete must NOT fire → falls to failure
    expect(result.status).toBe('failure')
    const appendedEvents = (session as any)._appended as Array<{ type: string; payload: unknown }>
    const taskCompleteEvent = appendedEvents.find(e => e.type === 'task_complete')
    expect(taskCompleteEvent).toBeUndefined()
  })

  it('fires when stdout contains the CURRENT repo PR URL AND sandbox has commits', async () => {
    // This is the correct positive case: current-repo URL + real commits = implicit fires.
    const currentRepoPrUrl = `${CURRENT_REPO_PR_PREFIX}123`
    const harness = new Harness({ repoUrlPrefixFn: () => CURRENT_REPO_PR_PREFIX })
    const session = makeSessionWithEvents([]) as any
    const sandbox = makeSandbox({
      hasCommitsBeyondBase: () => true,
      diffSinceBase: vi.fn().mockResolvedValue('--- src/foo.ts\n+++ src/foo.ts\n'),
    })
    const agent = makeAgentThatExits(`Work done. PR: ${currentRepoPrUrl}`, 30)

    const result = await harness.run(
      agent, makeFakeToolSet(), session, sandbox as any, CONTEXT, 5000, 4000
    )

    expect(result.status).toBe('success')
    expect(result.summary).toContain(currentRepoPrUrl)
    const appendedEvents = (session as any)._appended as Array<{ type: string; payload: unknown }>
    const taskCompleteEvent = appendedEvents.find(e => e.type === 'task_complete')
    expect(taskCompleteEvent).toBeDefined()
    expect((taskCompleteEvent?.payload as any)?.source).toBe('implicit')
  })

  it('does NOT fire when stdout has current-repo URL but sandbox has NO commits', async () => {
    // Worker just printed the PR URL but didn't write code (agent re-ran / stale stdout).
    const currentRepoPrUrl = `${CURRENT_REPO_PR_PREFIX}456`
    const harness = new Harness({ repoUrlPrefixFn: () => CURRENT_REPO_PR_PREFIX })
    const session = makeSessionWithEvents([]) as any
    const sandbox = makeSandbox({
      hasCommitsBeyondBase: () => false, // NO commits — gate must block
    })
    const agent = makeAgentThatExits(`PR already exists: ${currentRepoPrUrl}`, 30)

    const result = await harness.run(
      agent, makeFakeToolSet(), session, sandbox as any, CONTEXT, 5000, 4000
    )

    // URL present but no commits → implicit-complete must NOT fire
    expect(result.status).toBe('failure')
    const appendedEvents = (session as any)._appended as Array<{ type: string; payload: unknown }>
    const taskCompleteEvent = appendedEvents.find(e => e.type === 'task_complete')
    expect(taskCompleteEvent).toBeUndefined()
  })
})

describe('M.13 — createPR uses worker branch, not UUID branch', () => {
  it('implicit-complete with UUID branch (no feature checkout) is blocked by M.12 no-commits gate', async () => {
    // If worker never called git checkout -b, they stayed on UUID branch chanakya/<runId>/<taskId>.
    // M.12's no-commits gate means if there were no commits, implicit doesn't fire.
    // This test simulates: UUID branch, no commits, foreign PR URL → no implicit.
    const harness = new Harness({ repoUrlPrefixFn: () => CURRENT_REPO_PR_PREFIX })
    const session = makeSessionWithEvents([]) as any
    const sandbox = makeSandbox({
      hasCommitsBeyondBase: () => false, // on UUID branch, no commits
      // branch stays as the default 'chanakya/run1/task1'
    })
    const agent = makeAgentThatExits(`saw ${FOREIGN_REPO_PR_URL} in some file`, 30)

    const result = await harness.run(
      agent, makeFakeToolSet(), session, sandbox as any, CONTEXT, 5000, 4000
    )

    // No commits + foreign URL → must NOT fire
    expect(result.status).toBe('failure')
    const appendedEvents = (session as any)._appended as Array<{ type: string; payload: unknown }>
    expect(appendedEvents.find(e => e.type === 'task_complete')).toBeUndefined()
  })
})

describe('M.14 — commitAllowlisted refuses OOS dirty files', () => {
  it('commitAllowlisted throws when dirty files fall outside the allowlist', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-m14-'))

    // Init a git repo in the temp dir
    execFileSync('git', ['init'], { cwd: tmpDir, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmpDir, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tmpDir, stdio: 'pipe' })

    // Write two files: one in-scope, one OOS
    fs.writeFileSync(path.join(tmpDir, 'allowed.ts'), 'export const x = 1\n')
    fs.writeFileSync(path.join(tmpDir, 'CLAUDE.md'), '# out of scope\n')

    const sb = new SandboxClass(tmpDir, 'test-branch', 'main')

    // Only allowlist 'allowed.ts'; CLAUDE.md is OOS — must throw.
    expect(() => sb.commitAllowlisted(['allowed.ts'], 'test commit')).toThrow(
      /out-of-scope dirty files.*CLAUDE\.md/
    )

    // Cleanup
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('dispatch-one-task returns failure when implicit-complete sandbox has OOS dirty files (M.14 gate)', async () => {
    // Simulate: harness returns implicit success (session has task_complete:source=implicit),
    // but sandbox.commitAllowlisted throws because OOS files are dirty.
    const sb = makeSandbox({
      hasCommitsBeyondBase: vi.fn().mockReturnValue(true),
      diffSinceBase: vi.fn().mockResolvedValue('diff'),
      // commitAllowlisted throws — OOS files detected (e.g. CLAUDE.md in worktree)
      commitAllowlisted: vi.fn().mockImplementation(() => {
        throw new Error('commitAllowlisted: out-of-scope dirty files: CLAUDE.md')
      }),
      push: vi.fn().mockResolvedValue(undefined),
      createPR: vi.fn().mockResolvedValue('https://github.com/sanchaymittal/chanakya/pull/99'),
    })
    const sandboxFactory = vi.fn().mockResolvedValue(sb)

    const selectAgentMock = vi.fn().mockResolvedValue({
      name: 'claude-code', model: 'claude-sonnet-4-6', // CI-allow-literal
    })

    // Harness mock: returns status:success with the '[implicit complete]' summary prefix,
    // which is how dispatch-one-task detects implicit-complete (M.13+M.14 path).
    const harnessMock = {
      run: vi.fn().mockResolvedValue({
        status: 'success',
        summary: '[implicit complete] PR: https://github.com/sanchaymittal/chanakya/pull/99',
        artifacts: [],
      }),
    }

    const result = await dispatchOneTask({
      runId: 'r1', taskId: 't-m14', name: 'my-task', intent: 'do thing',
      agentType: 'auto', baseBranch: 'main',
      _harness: harnessMock as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: selectAgentMock as any,
    })

    // M.14 gate: OOS files → dispatch returns failure, NOT a destructive PR
    expect(result.status).toBe('failure')
    expect(result.summary).toContain('OOS')
    // push and createPR must NOT have been called
    expect(sb.push).not.toHaveBeenCalled()
    expect(sb.createPR).not.toHaveBeenCalled()
  })
})

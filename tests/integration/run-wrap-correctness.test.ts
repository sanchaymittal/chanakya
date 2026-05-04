import { describe, it, expect, vi, beforeEach } from 'vitest'
import { dispatchOneTask } from '../../src/core/dispatch-one-task'

// Mock database and session to avoid FK constraints
vi.mock('../../src/memory/sqlite', () => ({
  createRun: vi.fn(),
  updateRunState: vi.fn(),
  appendEvent: vi.fn(),
  getRun: vi.fn(),
  insertTokenUsage: vi.fn(),
}))

vi.mock('../../src/runtime/session', () => ({
  Session: class MockSession {
    constructor(runId: string, taskId: string) {}
    append(type: string, payload: unknown) {}
    markComplete(summary: string) {}
    markFailed(reason: string) {}
  },
}))

describe('run-wrap-correctness: FIX #1 verify diff non-empty', () => {
  it('skips PR creation when diff is empty, marks task failed', async () => {
    const mockSandbox = {
      root: '/tmp/sandbox',
      branch: 'chanakya/r1/t1',
      diffSinceBase: async () => '', // Empty diff
      commitAll: async () => {},
      push: async () => {},
      createPR: vi.fn(async () => 'https://github.com/owner/repo/pull/1'),
      remove: vi.fn(async () => {}),
      hasCommitsBeyondBase: () => false,
      hasUncommittedChanges: () => false,
      currentBranch: () => 'chanakya/r1/t1',
      remoteBranchUrl: () => null,
    }

    const mockAdapter = {
      name: 'opencode',
      supportedModels: () => ['x/y'],
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: async function* () {
        yield { type: 'done', summary: 'completed but no changes' }
      },
      cancel: async () => {},
    }

    const result = await dispatchOneTask({
      runId: 'r1',
      taskId: 't1',
      name: 'test',
      intent: 'make no changes',
      agentType: 'opencode',
      baseBranch: 'main',
      publishMode: 'pr',
      _sandboxFactory: async () => mockSandbox as any,
      _adapterFactory: () => mockAdapter as any,
      _mcpServerFactory: () => ({
        start: async () => ({ url: 'http://127.0.0.1:9999' }),
        stop: async () => {},
      }),
    })

    // FIX #1: Should NOT call createPR when diff is empty
    expect(mockSandbox.createPR).not.toHaveBeenCalled()
    // Should mark task as failed
    expect(result.status).toBe('failure')
    expect(result.summary).toContain('empty') // Or similar reason
  })
})

describe('run-wrap-correctness: FIX #2 honor brief-specified branch', () => {
  it('uses custom branch name when worker checked one out', async () => {
    const mockSandbox = {
      root: '/tmp/sandbox',
      branch: 'chanakya/r1/t1', // Default auto-generated
      diffSinceBase: async () => 'diff --git a/file.txt\n+changed',
      commitAll: async () => {},
      push: async () => {},
      createPR: vi.fn(async () => 'https://github.com/owner/repo/pull/42'),
      remove: async () => {},
      hasCommitsBeyondBase: () => true,
      hasUncommittedChanges: () => false,
      currentBranch: () => 'feature/custom-feature', // Worker checked out custom branch
      remoteBranchUrl: () => 'feature/custom-feature',
    }

    const mockAdapter = {
      name: 'opencode',
      supportedModels: () => ['x/y'],
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: async function* () {
        yield { type: 'done', summary: 'implemented feature' }
      },
      cancel: async () => {},
    }

    await dispatchOneTask({
      runId: 'r2',
      taskId: 't2',
      name: 'test',
      intent: 'add feature',
      agentType: 'opencode',
      baseBranch: 'main',
      publishMode: 'pr',
      _sandboxFactory: async () => mockSandbox as any,
      _adapterFactory: () => mockAdapter as any,
      _mcpServerFactory: () => ({
        start: async () => ({ url: 'http://127.0.0.1:9999' }),
        stop: async () => {},
      }),
    })

    // FIX #2: Should use 'feature/custom-feature' branch when creating PR, not auto-generated 'chanakya/r1/t1'
    expect(mockSandbox.createPR).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      'feature/custom-feature' // Custom branch name passed to createPR
    )
  })
})

describe('run-wrap-correctness: FIX #3 preserve worktree on PR-create failure', () => {
  it('preserves sandbox when gh pr create fails, does not remove', async () => {
    const mockSandbox = {
      root: '/tmp/sandbox',
      branch: 'chanakya/r3/t3',
      diffSinceBase: async () => 'diff --git a/file.txt\n+changed',
      commitAll: async () => {},
      push: async () => {},
      createPR: vi.fn(async () => {
        const err = new Error('gh pr create failed')
        ;(err as any).stderr = Buffer.from('error: A pull request for branch already exists')
        throw err
      }),
      remove: vi.fn(async () => {}),
      hasCommitsBeyondBase: () => true,
      hasUncommittedChanges: () => false,
      currentBranch: () => 'chanakya/r3/t3',
      remoteBranchUrl: () => 'chanakya/r3/t3',
    }

    const mockAdapter = {
      name: 'opencode',
      supportedModels: () => ['x/y'],
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: async function* () {
        yield { type: 'done', summary: 'completed with changes' }
      },
      cancel: async () => {},
    }

    const result = await dispatchOneTask({
      runId: 'r3',
      taskId: 't3',
      name: 'test',
      intent: 'make changes',
      agentType: 'opencode',
      baseBranch: 'main',
      publishMode: 'pr',
      _sandboxFactory: async () => mockSandbox as any,
      _adapterFactory: () => mockAdapter as any,
      _mcpServerFactory: () => ({
        start: async () => ({ url: 'http://127.0.0.1:9999' }),
        stop: async () => {},
      }),
    })

    // FIX #3: Should NOT remove sandbox when PR creation fails
    expect(mockSandbox.remove).not.toHaveBeenCalled()
    // Should still return the worktree info for debugging
    expect(result.status).toBe('success') // Partial success — diff exists even if PR failed
    // prUrl may or may not be extracted from error (depends on error format)
    // but the sandbox should be returned in _sandbox field for inspection
    expect(result._sandbox).toBeDefined()
  })
})

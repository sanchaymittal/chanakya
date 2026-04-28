/**
 * Phase 37 / T6 — Sub-agent decomposition via register_task
 *
 * Scenario: The root task's worker calls register_task twice (children B and C,
 * both depending on root), then signals task_complete. The coordinator's existing
 * fan-out (_handleTaskComplete) should unblock B and C, dispatch them, and bring
 * all three nodes to 'completed'.
 *
 * This test exercises the real RunCoordinator.execute() + _handleTaskComplete +
 * fan-out path with Sandbox and Harness mocked out.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import { RunCoordinator } from '../../src/coordinator/run-coordinator'
import { createRun, getRunThreads, closeDb } from '../../src/memory/sqlite'

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('../../src/runtime/sandbox', () => ({
  Sandbox: {
    create: vi.fn().mockResolvedValue({
      root: '/fake/sb',
      branch: 'feat/task-branch',
      diffSinceBase: vi.fn().mockResolvedValue('--- a/f\n+++ b/f\n@@ -1 +1 @@\n+x\n'),
      commitAll: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
      push: vi.fn().mockResolvedValue(undefined),
      createPR: vi.fn().mockResolvedValue('http://pr-url'),
    }),
  },
}))

vi.mock('../../src/agents/catalog', () => ({
  selectAgent: vi.fn().mockResolvedValue({
    name: 'gemini',
    bootstrap: vi.fn().mockResolvedValue(undefined),
    start: vi.fn().mockResolvedValue({
      on: vi.fn(),
      stdout: { on: vi.fn() },
      stderr: { on: vi.fn() },
      kill: vi.fn(),
    }),
  }),
  AGENT_CATALOG: [],
  listAgents: vi.fn().mockReturnValue(['gemini']),
}))

/**
 * Harness mock: behaviour depends on the task being run.
 *
 * - Root task ('root'): registers children B and C (both depending on root)
 *   via the toolset that is passed in, then returns success.
 * - Child tasks ('child-b', 'child-c'): return success immediately.
 *
 * dispatchOneTask passes the toolset to harness.run as the second argument.
 * The contextPacket (5th arg) has taskName so we know which task we're in.
 */
vi.mock('../../src/runtime/harness', () => ({
  Harness: vi.fn().mockImplementation(function () {
    return {
      run: vi.fn().mockImplementation(async (
        _agent: unknown,
        toolset: { execute: (name: string, input: unknown) => Promise<string> },
        _session: unknown,
        _sandbox: unknown,
        contextPacket: { taskName: string }
      ) => {
        if (contextPacket.taskName === 'root') {
          // Register child-b with no deps (root is parent, but root isn't in the graph's
          // blocked-dep sense since it's currently *running*). Per the spec, children
          // depend on root so they land in 'blocked' and get unblocked when root completes.
          await toolset.execute('register_task', {
            spec: { name: 'child-b', intent: 'child B work' },
            dependsOn: ['root'],
          })
          await toolset.execute('register_task', {
            spec: { name: 'child-c', intent: 'child C work' },
            dependsOn: ['root'],
          })
        }
        return { status: 'success', diff: '+stub', summary: `${contextPacket.taskName} done`, artifacts: [] }
      }),
    }
  }),
}))

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('RunCoordinator — sub-agent decomposition via register_task (T6)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.CHANAKYA_DB_PATH = ':memory:'
  })

  afterEach(() => {
    closeDb()
    delete process.env.CHANAKYA_DB_PATH
  })

  it('root registers B and C; all 3 nodes reach completed; threads show parent + 2 children', async () => {
    const runId = uuidv4()
    createRun(runId, 'decomposition test', 'main')

    const coordinator = new RunCoordinator()
    const result = await coordinator.execute({ runId, intent: 'decomposition test', baseBranch: 'main' })

    // Run must succeed (all tasks completed, none failed)
    expect(result.finalStatus).toBe('success')
    expect(result.runId).toBe(runId)

    // Graph must have root + B + C = 3 task nodes
    const nodes = coordinator.taskGraph().allNodes()
    const taskNames = nodes.map(n => n.name).sort()
    expect(taskNames).toEqual(['child-b', 'child-c', 'root'])

    // All 3 must be completed
    for (const node of nodes) {
      expect(node.status).toBe('completed')
    }

    // Threads: coordinator thread + root + child-b + child-c = 4 total
    // (coordinator thread is created in execute(); 3 task threads created by
    //  createThread calls in execute() [root] and register_task [B, C])
    const threads = getRunThreads(runId)
    const taskThreads = threads.filter((t: { id: string }) => !t.id.startsWith('coordinator:'))
    expect(taskThreads).toHaveLength(3)

    // B and C threads must have root as their parent
    const rootThread = taskThreads.find((t: { id: string; parent_id: string | null }) =>
      nodes.find(n => n.name === 'root' && n.taskId === t.id)
    )
    expect(rootThread).toBeDefined()

    const rootTaskId = nodes.find(n => n.name === 'root')!.taskId
    const childThreads = taskThreads.filter((t: { id: string; parent_id: string | null }) => t.id !== rootTaskId)
    for (const ct of childThreads) {
      // register_task sets parent_id = ctx.session.threadId = root task's taskId
      expect(ct.parent_id).toBe(rootTaskId)
    }
  })
})

/**
 * F-07: DAG re-spawn honors t.spec.agent and t.spec.model on downstream tasks.
 *
 * Regression guard: _handleTaskComplete used to always spawn with 'auto',
 * ignoring the downstream task's own agent/model spec. This test verifies
 * that completing a parent task triggers the child with the child's pinned
 * agent and model.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import { RunCoordinator } from '../../src/coordinator/run-coordinator'
import { createRun, closeDb, insertDagTask, updateDagTaskStatus } from '../../src/memory/sqlite'
import type { TaskNode } from '../../src/types/task'

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('../../src/runtime/sandbox', () => ({
  Sandbox: {
    create: vi.fn().mockResolvedValue({
      root: '/fake/sb',
      branch: 'feat/task-branch',
      diffSinceBase: vi.fn().mockResolvedValue(''),
      commitAll: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
      push: vi.fn().mockResolvedValue(undefined),
      createPR: vi.fn().mockResolvedValue('http://pr-url'),
    }),
  },
}))

vi.mock('../../src/runtime/harness', () => ({
  Harness: vi.fn().mockImplementation(function () {
    return {
      run: vi.fn().mockResolvedValue({
        status: 'success',
        diff: '',
        summary: 'done',
        artifacts: [],
      }),
    }
  }),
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

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function makeTask(overrides: Partial<TaskNode> = {}): TaskNode {
  const name = overrides.name ?? `task-${uuidv4().slice(0, 8)}`
  return {
    taskId: uuidv4(),
    name,
    spec: { name, intent: 'do work', agent: 'auto' as const },
    dependsOn: [],
    status: 'pending',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('F-07 — DAG re-spawn honors downstream task agent/model spec', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.CHANAKYA_DB_PATH = ':memory:'
  })

  afterEach(() => {
    closeDb()
    delete process.env.CHANAKYA_DB_PATH
  })

  it('_handleTaskComplete spawns downstream task with its pinned agent and model', async () => {
    const runId = uuidv4()
    createRun(runId, 'dag-agent-test', 'main')

    const coordinator = new RunCoordinator()

    // Capture _spawnTask calls via cast to bypass private access
    const spawnCalls: Array<{ taskId: string; agent: string; model?: string }> = []
    ;(coordinator as any)._spawnTask = vi.fn(async (t: TaskNode, agent: string, model?: string) => {
      spawnCalls.push({ taskId: t.taskId, agent, model })
    })

    // Initialize coordinator state without running (headless = true)
    ;(coordinator as any)._runId = runId
    ;(coordinator as any)._runState = 'running'
    ;(coordinator as any)._headless = true

    // Insert a parent task and a downstream task with a pinned agent
    const parentTask = makeTask({
      name: 'parent',
      status: 'running',
      spec: { name: 'parent', intent: 'parent work', agent: 'auto' },
    })
    const childTask = makeTask({
      name: 'child',
      status: 'blocked',
      dependsOn: [parentTask.taskId],
      spec: { name: 'child', intent: 'child work', agent: 'claude-code', model: 'claude-sonnet-4-6' },
    })

    insertDagTask(parentTask, runId)
    insertDagTask(childTask, runId)
    updateDagTaskStatus(parentTask.taskId, 'running')
    updateDagTaskStatus(childTask.taskId, 'blocked')

    // Hydrate the coordinator's in-memory graph from DB (resume-style setup)
    const graph = (coordinator as any)._graph
    graph.add(parentTask.taskId, parentTask.spec, [])
    graph.add(childTask.taskId, childTask.spec, [parentTask.taskId])
    graph.transition(parentTask.taskId, 'running')
    graph.transition(childTask.taskId, 'blocked')

    // Simulate completing the parent task → should trigger child spawn
    await (coordinator as any)._handleTaskComplete(parentTask.taskId)

    // The child spawn should use child's pinned agent and model, not 'auto'
    const childSpawn = spawnCalls.find(c => c.taskId === childTask.taskId)
    expect(childSpawn).toBeDefined()
    expect(childSpawn!.agent).toBe('claude-code')
    expect(childSpawn!.model).toBe('claude-sonnet-4-6')
  })

  it('_handleTaskComplete falls back to auto when downstream task has no pinned agent', async () => {
    const runId = uuidv4()
    createRun(runId, 'dag-agent-fallback', 'main')

    const coordinator = new RunCoordinator()
    const spawnCalls: Array<{ taskId: string; agent: string; model?: string }> = []
    ;(coordinator as any)._spawnTask = vi.fn(async (t: TaskNode, agent: string, model?: string) => {
      spawnCalls.push({ taskId: t.taskId, agent, model })
    })

    ;(coordinator as any)._runId = runId
    ;(coordinator as any)._runState = 'running'
    ;(coordinator as any)._headless = true

    const parentTask = makeTask({
      name: 'parent-2',
      status: 'running',
      spec: { name: 'parent-2', intent: 'parent work' },
    })
    const childTask = makeTask({
      name: 'child-2',
      status: 'blocked',
      dependsOn: [parentTask.taskId],
      spec: { name: 'child-2', intent: 'child work' }, // no agent pinned
    })

    insertDagTask(parentTask, runId)
    insertDagTask(childTask, runId)
    updateDagTaskStatus(parentTask.taskId, 'running')
    updateDagTaskStatus(childTask.taskId, 'blocked')

    const graph = (coordinator as any)._graph
    graph.add(parentTask.taskId, parentTask.spec, [])
    graph.add(childTask.taskId, childTask.spec, [parentTask.taskId])
    graph.transition(parentTask.taskId, 'running')
    graph.transition(childTask.taskId, 'blocked')

    await (coordinator as any)._handleTaskComplete(parentTask.taskId)

    const childSpawn = spawnCalls.find(c => c.taskId === childTask.taskId)
    expect(childSpawn).toBeDefined()
    expect(childSpawn!.agent).toBe('auto')
    expect(childSpawn!.model).toBeUndefined()
  })
})

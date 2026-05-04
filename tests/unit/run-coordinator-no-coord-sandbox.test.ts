/**
 * Phase 37 T4: Verify that RunCoordinator no longer creates a coordinator sandbox.
 *
 * A successful run with N tasks produces exactly N task-scoped Sandbox.create calls.
 * No Sandbox.create call should use 'coordinator' as the slug.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import { RunCoordinator } from '../../src/coordinator/run-coordinator'
import { createRun, closeDb } from '../../src/memory/sqlite'

vi.mock('../../src/agents/adapters', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/agents/adapters')>()
  return {
    ...actual,
    getAdapter: vi.fn().mockReturnValue({
      start: async function*() { yield { type: 'done', summary: 'subagent-summary' } },
      supportedModels: () => ['gemini-3.0-pro'],
      cancel: vi.fn()
    }),
  }
});

// ---------------------------------------------------------------------------
// Mocks — same pattern as resume.test.ts
// ---------------------------------------------------------------------------

vi.mock('../../src/runtime/observer-server', () => ({
  ObserverServer: class {
    async start() {}
    async stop() {}
  },
}))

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
      currentBranch: vi.fn().mockReturnValue('feat/task-branch'),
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

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('RunCoordinator — no coordinator sandbox (T4)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.CHANAKYA_DB_PATH = ':memory:'
  })

  afterEach(() => {
    closeDb()
    delete process.env.CHANAKYA_DB_PATH
  })

  it('single-task run: Sandbox.create is called once (for the task), never for coordinator', async () => {
    const { Sandbox } = await import('../../src/runtime/sandbox')
    const runId = uuidv4()
    createRun(runId, 'test single task', 'main')

    const coordinator = new RunCoordinator()
    const result = await coordinator.execute({ runId, intent: 'test single task', baseBranch: 'main' })

    expect(result.finalStatus).toMatch(/^(success|partial|failure)$/)

    // There must be NO call with 'coordinator' as the slug
    expect(Sandbox.create).not.toHaveBeenCalledWith(
      expect.anything(), 'coordinator', expect.anything()
    )

    // Sandbox.create should have been called exactly once (one task sandbox)
    expect(Sandbox.create).toHaveBeenCalledTimes(1)
  })

  it('execute() with baseBranch passes branch to task sandbox, not coordinator', async () => {
    const { Sandbox } = await import('../../src/runtime/sandbox')
    const runId = uuidv4()
    createRun(runId, 'branch threading test', 'feat/custom')

    const coordinator = new RunCoordinator()
    await coordinator.execute({ runId, intent: 'branch threading test', baseBranch: 'feat/custom' })

    // The single task sandbox must receive 'feat/custom' as baseBranch
    // Sandbox.create(runId, taskId, baseBranch) — third arg is baseBranch
    expect(Sandbox.create).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      'feat/custom'
    )

    // And still no 'coordinator' sandbox
    expect(Sandbox.create).not.toHaveBeenCalledWith(
      expect.anything(), 'coordinator', expect.anything()
    )
  })

  it('headless initialize() + spawnTask(): task sandbox created, no coordinator sandbox', async () => {
    const { Sandbox } = await import('../../src/runtime/sandbox')
    const runId = uuidv4()
    createRun(runId, 'mcp path test', 'main')

    const coordinator = new RunCoordinator()
    await coordinator.initialize({ runId, intent: 'mcp path test', baseBranch: 'main' })

    // Before spawnTask, no Sandbox.create calls should have been made
    expect(Sandbox.create).not.toHaveBeenCalledWith(
      expect.anything(), 'coordinator', expect.anything()
    )

    await coordinator.spawnTask({ name: 'my-task', intent: 'do the thing' })

    // After spawnTask, still no coordinator sandbox
    expect(Sandbox.create).not.toHaveBeenCalledWith(
      expect.anything(), 'coordinator', expect.anything()
    )
    // But exactly one task sandbox was created
    expect(Sandbox.create).toHaveBeenCalledTimes(1)
  })
})

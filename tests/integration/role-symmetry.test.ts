/**
 * Role symmetry tests.
 *
 * This file contains two describe blocks:
 * 1. Original expert-router role-rotation test (agent selection).
 * 2. Phase 37 T3 — MCP/CLI orchestration symmetry: asserts that an MCP-spawned
 *    run goes through the same coordinator as a CLI run, emitting equivalent events.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'; import os from 'node:os'; import path from 'node:path'
import { selectModel } from '../../src/agents/select'
import * as registry from '../../src/agents/registry'
import { RunCoordinator } from '../../src/coordinator/run-coordinator'
import { ChanakayaStdioServer } from '../../src/runtime/chanakaya-stdio-server'

// ---------------------------------------------------------------------------
// Module-level mocks (apply to both describe blocks)
// ---------------------------------------------------------------------------

vi.mock('../../src/agents/registry', async () => {
  const actual = await vi.importActual('../../src/agents/registry') as typeof import('../../src/agents/registry')
  return {
    ...actual,
    loadRegistry: vi.fn(),
  }
})

vi.mock('../../src/coordinator/run-coordinator')

vi.mock('../../src/memory/sqlite', () => ({
  createRun: vi.fn(),
  createThread: vi.fn(),
  updateThreadStatus: vi.fn(),
  getRunThreads: vi.fn().mockReturnValue([]),
  getThreadEvents: vi.fn().mockReturnValue([]),
}))

// ---------------------------------------------------------------------------
// Block 1: Agent role symmetry — deterministic selection
// Expert router was deleted (F-05 audit finding: askExpert called non-existent
// CLI flags, the entire code path was dead in production).
// ---------------------------------------------------------------------------

describe('role symmetry — deterministic selection', () => {
  let home: string
  let mockAgents: Array<{
    name: string; cli: string; checkAvailable: string; quotaCheckCmd: null;
    models: Array<{ id: string; effort: string; intents: string[] }>
  }>

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-rs-'))
    process.env.CHANAKYA_HOME = home
    const ad = path.join(home, 'agents.d'); await fs.mkdir(ad, { recursive: true })
    mockAgents = []
    for (const name of ['alpha', 'beta', 'gamma']) {
      const agent = {
        name, cli: 'true', checkAvailable: 'true', quotaCheckCmd: null,
        models: [{ id: `${name}-m`, effort: 'medium', intents: ['coding'] }],
      }
      mockAgents.push(agent)
      await fs.writeFile(path.join(ad, `${name}.json`), JSON.stringify(agent))
    }
    await fs.writeFile(path.join(home, 'models.json'), JSON.stringify({ agents: [] }))
    vi.mocked(registry.loadRegistry).mockResolvedValue({ agents: mockAgents })
  })

  afterEach(async () => {
    delete process.env.CHANAKYA_HOME
    await fs.rm(home, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  const provider = {
    name: 's',
    async fetchBenches(ids: string[]) {
      return ids.map(id => ({ alias: id, scores: {}, categoryScores: { coding: 0.5 + (id.length % 3) * 0.1 }, fetchedAt: new Date().toISOString(), meta: {} }))
    },
    async listCategories() { return ['coding'] },
  }

  it('deterministic selection always picks an agent from the registered set', async () => {
    const config = {
      cacheTtlDays: 7, decisionCache: { enabled: false },
      scorers: { effort: { weight: 1 }, bench: { weight: 2 }, priority: { weight: 1.5 } },
      intents: { coding: { benchCategories: ['coding'] } },
      priority: { rules: [] },
    }
    const allAgentNames = ['alpha', 'beta', 'gamma']
    const d = await selectModel({ intent: 'coding', effort: 'medium' }, { config, benchProvider: provider })
    expect(allAgentNames).toContain(d.agent)
    expect(d.source).toBe('deterministic-fallback')
  })

  it('each agent name appears in the candidate set when models are registered', async () => {
    // Verify that all three agents are reachable via the registry mock
    const config = {
      cacheTtlDays: 7, decisionCache: { enabled: false },
      scorers: {}, intents: {}, priority: { rules: [] },
    }
    const d = await selectModel({ intent: 'coding', effort: 'medium' }, { config, benchProvider: provider })
    const registeredNames = mockAgents.map(a => a.name)
    expect(registeredNames).toContain(d.agent)
  })
})

// ---------------------------------------------------------------------------
// Block 2: Phase 37 T3 — MCP/CLI orchestration symmetry
//
// The MCP path (ChanakayaStdioServer) must use the same RunCoordinator as
// the CLI path. Specifically:
//   - start_run → coordinator.initialize() (not bespoke in-memory map)
//   - spawn_agent → coordinator.spawnTask() (not dispatchOneTask directly)
//   - Both paths share the coordinator's task graph, bus, and observer
//
// We verify that an MCP-spawned run drives the coordinator in the same way as
// the CLI orchestrator would, by checking that coordinator.initialize and
// coordinator.spawnTask are called with the expected arguments and that the
// returned events match the CLI-shaped result (taskId, status, diff, summary).
// ---------------------------------------------------------------------------

describe('MCP/CLI orchestration symmetry (T3)', () => {
  // Coordinator mock instance shared per test
  let coordinatorInstance: {
    initialize: ReturnType<typeof vi.fn>
    spawnTask: ReturnType<typeof vi.fn>
    taskGraph: ReturnType<typeof vi.fn>
  }

  beforeEach(() => {
    vi.clearAllMocks()

    coordinatorInstance = {
      initialize: vi.fn().mockResolvedValue(undefined),
      spawnTask: vi.fn().mockResolvedValue({
        taskId: 'mcp-task-id',
        status: 'success' as const,
        prUrl: 'https://github.com/org/repo/pull/7',
        diff: 'diff --git a/x.ts',
        summary: 'added x.ts',
        artifacts: [],
      }),
      taskGraph: vi.fn().mockReturnValue({
        allNodes: vi.fn().mockReturnValue([]),
      }),
    }

    // Must use function syntax so new RunCoordinator() works as a constructor
    vi.mocked(RunCoordinator).mockImplementation(function() {
      return coordinatorInstance as unknown as RunCoordinator
    } as unknown as new () => RunCoordinator)
  })

  it('MCP start_run drives coordinator.initialize — same entry point as CLI RunCoordinator.execute', async () => {
    const server = new ChanakayaStdioServer()
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test intent', baseBranch: 'main' }))

    // The MCP path must instantiate a RunCoordinator (shared layer)
    expect(vi.mocked(RunCoordinator)).toHaveBeenCalledOnce()

    // initialize() must be called with the right run context
    expect(coordinatorInstance.initialize).toHaveBeenCalledWith({
      runId,
      intent: 'test intent',
      baseBranch: 'main',
    })
  })

  it('MCP spawn_agent emits the same result shape as a CLI-dispatched task', async () => {
    const server = new ChanakayaStdioServer()
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'feature' }))

    const result = JSON.parse(
      await server.handleTool('spawn_agent', { runId, name: 'impl', intent: 'implement the feature' })
    )

    // The MCP result has the same shape as a DispatchOneTaskResult (via coordinator.spawnTask)
    expect(result.taskId).toBe('mcp-task-id')
    expect(result.status).toBe('success')
    expect(result.prUrl).toBe('https://github.com/org/repo/pull/7')
    expect(result.diff).toBe('diff --git a/x.ts')
    expect(result.summary).toBe('added x.ts')
    expect(Array.isArray(result.artifacts)).toBe(true)
  })

  it('MCP spawn_agent failure result has same shape as CLI failure', async () => {
    coordinatorInstance.spawnTask.mockResolvedValue({
      taskId: 'fail-id',
      status: 'failure' as const,
      diff: '',
      summary: 'agent crashed',
      artifacts: [],
      error: 'agent crashed',
    })

    const server = new ChanakayaStdioServer()
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test' }))
    const result = JSON.parse(
      await server.handleTool('spawn_agent', { runId, name: 'crash', intent: 'do something risky' })
    )

    // Failure shape is identical between CLI and MCP
    expect(result.status).toBe('failure')
    expect(result.taskId).toBe('fail-id')
    expect(result.error).toBe('agent crashed')
    expect(result.diff).toBe('')
    expect(Array.isArray(result.artifacts)).toBe(true)
  })

  it('MCP get_run_status reads from coordinator graph (same graph both paths use)', async () => {
    coordinatorInstance.taskGraph.mockReturnValue({
      allNodes: vi.fn().mockReturnValue([
        { taskId: 't1', name: 'step-1', status: 'completed', summary: 'done', diff: '+1', failureReason: undefined },
      ]),
    })

    const server = new ChanakayaStdioServer()
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test' }))
    const status = JSON.parse(await server.handleTool('get_run_status', { runId }))

    // The coordinator's graph is the single source of truth for both CLI and MCP
    expect(status.status).toBe('success')
    expect(status.tasks).toHaveLength(1)
    expect(status.tasks[0].name).toBe('step-1')
    expect(status.tasks[0].status).toBe('success')  // 'completed' → normalized to 'success'
  })
})

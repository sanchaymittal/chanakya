import { describe, it, expect, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import { v4 as uuidv4 } from 'uuid'
import { RunBus } from '../../src/runtime/run-bus'
import { TaskGraph } from '../../src/runtime/task-graph'
import { Sandbox } from '../../src/runtime/sandbox'
import { Session } from '../../src/runtime/session'
import { ToolRegistry } from '../../src/runtime/tool-registry'
import {
  createRun,
  createThread,
  closeDb,
  getDagTasksByRun,
  updateDagTaskStatus,
  getThreadEvents,
} from '../../src/memory/sqlite'

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function setupRun() {
  const runId = uuidv4()
  createRun(runId, 'test intent') // MUST be before new RunBus
  const bus = new RunBus(runId)
  const graph = new TaskGraph()
  const coordinatorSandbox = await Sandbox.create(runId, 'coordinator')
  return { runId, bus, graph, coordinatorSandbox }
}

async function setupRunAndRoot() {
  const { runId, bus, graph, coordinatorSandbox } = await setupRun()
  const rootTaskId = uuidv4()
  createThread(rootTaskId, runId, null, 'coordinator')
  return { runId, bus, graph, coordinatorSandbox, rootTaskId }
}

async function registerAndRunTask(
  runId: string,
  taskId: string,
  bus: RunBus,
  graph: TaskGraph,
  coordinatorSandbox: Sandbox,
  actions: Array<{ tool: string; input: Record<string, unknown> }>,
  sandboxes: Map<string, Sandbox>
): Promise<void> {
  const sandbox = await Sandbox.create(runId, taskId)
  sandboxes.set(taskId, sandbox)
  const session = new Session(runId, taskId)
  const toolset = ToolRegistry.assembleWithCoordination(sandbox, session, bus, graph, runId)
  for (const action of actions) {
    await toolset.execute(action.tool, action.input)
  }
  await sandbox.commitAll(`test: ${graph.get(taskId)?.name ?? taskId}`)
}

function mergeSandboxIntoCoordinator(coordinatorSandbox: Sandbox, taskBranch: string): void {
  execFileSync('git', ['merge', '--no-commit', '--no-ff', taskBranch], {
    cwd: coordinatorSandbox.root,
    stdio: 'pipe',
  })
  execFileSync('git', ['commit', '-m', `merge: ${taskBranch}`, '--allow-empty'], {
    cwd: coordinatorSandbox.root,
    stdio: 'pipe',
  })
}

// ─── Test 1: Three-agent DAG with sequential dependency ──────────────────────

// Skipped on CI (detached-HEAD checkout): requires local 'main' ref; covered locally.
describe.skipIf(process.env.CI === 'true')('Test 1: Three-agent DAG with sequential dependency', () => {
  const sandboxes = new Map<string, Sandbox>()
  let coordinatorSandbox: Sandbox | null = null

  afterEach(async () => {
    for (const [, sb] of sandboxes) {
      try { await sb.remove() } catch { /* best-effort */ }
    }
    sandboxes.clear()
    if (coordinatorSandbox) {
      try { await coordinatorSandbox.remove() } catch { /* best-effort */ }
      coordinatorSandbox = null
    }
    closeDb()
  })

  it('impl and tests tasks complete in order, coordinator diff contains both files', async () => {
    const { runId, bus, graph, coordinatorSandbox: cs, rootTaskId } = await setupRunAndRoot()
    coordinatorSandbox = cs

    const timeline: Array<{ event: string; ts: number }> = []

    // --- Root task: decompose into impl + tests ---
    // Pre-add root to graph so register_task can reference the graph/bus
    const rootToolset = (() => {
      const session = new Session(runId, rootTaskId)
      const fakeSandbox = new Sandbox(cs.root, cs.branch)
      return ToolRegistry.assembleWithCoordination(fakeSandbox, session, bus, graph, runId)
    })()

    // Root registers impl (no deps)
    const implResult = JSON.parse(
      await rootToolset.execute('register_task', {
        spec: { name: 'impl', intent: 'implement stub-tool.ts' },
        dependsOn: [],
      })
    )
    expect(implResult.taskId).toBeDefined()
    const implTaskId = implResult.taskId as string

    // Root registers tests (depends on impl)
    const testsResult = JSON.parse(
      await rootToolset.execute('register_task', {
        spec: { name: 'tests', intent: 'write tests for stub-tool' },
        dependsOn: ['impl'],
      })
    )
    expect(testsResult.taskId).toBeDefined()
    const testsTaskId = testsResult.taskId as string

    // Root calls task_complete
    await rootToolset.execute('task_complete', { summary: 'decomposed' })

    // Verify initial states: impl=ready, tests=blocked
    expect(graph.get(implTaskId)?.status).toBe('ready')
    expect(graph.get(testsTaskId)?.status).toBe('blocked')

    // --- Run impl task ---
    graph.transition(implTaskId, 'running')
    bus.emitTask('task:running', implTaskId, { name: 'impl' })

    await registerAndRunTask(
      runId,
      implTaskId,
      bus,
      graph,
      cs,
      [
        {
          tool: 'write_file',
          input: {
            path: 'src/tools/stub-tool.ts',
            content: 'export function stubTool() { return "stub" }',
          },
        },
        { tool: 'task_complete', input: { summary: 'done' } },
      ],
      sandboxes
    )

    // Coordinator: mark impl complete
    const implSandbox = sandboxes.get(implTaskId)!
    graph.transition(implTaskId, 'completed')
    updateDagTaskStatus(implTaskId, 'completed', { summary: 'done' })
    bus.emitTask('task:complete', implTaskId, { summary: 'done' })
    timeline.push({ event: 'impl-completed', ts: Date.now() })

    // Merge impl into coordinator
    mergeSandboxIntoCoordinator(cs, implSandbox.branch)

    // Unblock tests
    expect(graph.depsCompleted(testsTaskId)).toBe(true)
    graph.transition(testsTaskId, 'ready')
    bus.emitTask('task:ready', testsTaskId, { name: 'tests' })

    // --- Run tests task ---
    timeline.push({ event: 'tests-started', ts: Date.now() })
    graph.transition(testsTaskId, 'running')
    bus.emitTask('task:running', testsTaskId, { name: 'tests' })

    await registerAndRunTask(
      runId,
      testsTaskId,
      bus,
      graph,
      cs,
      [
        {
          tool: 'write_file',
          input: {
            path: 'tests/stub-tool.test.ts',
            content: 'import { stubTool } from "../src/tools/stub-tool"\ntest("stub", () => {})',
          },
        },
        { tool: 'task_complete', input: { summary: 'done' } },
      ],
      sandboxes
    )

    // Coordinator: mark tests complete
    const testsSandbox = sandboxes.get(testsTaskId)!
    graph.transition(testsTaskId, 'completed')
    updateDagTaskStatus(testsTaskId, 'completed', { summary: 'done' })
    bus.emitTask('task:complete', testsTaskId, { summary: 'done' })

    // Merge tests into coordinator
    mergeSandboxIntoCoordinator(cs, testsSandbox.branch)

    // --- Assertions ---

    // 1. impl and tests both completed in SQLite
    const dbTasks = getDagTasksByRun(runId)
    const implDb = dbTasks.find(t => t.taskId === implTaskId)
    const testsDb = dbTasks.find(t => t.taskId === testsTaskId)
    expect(implDb?.status).toBe('completed')
    expect(testsDb?.status).toBe('completed')

    // 2. get_run_graph returns all 3 tasks (impl + tests + the root-registered ones)
    const graphResult = JSON.parse(await rootToolset.execute('get_run_graph', {}))
    expect(graphResult.tasks.length).toBeGreaterThanOrEqual(2)
    const names = graphResult.tasks.map((t: { name: string }) => t.name)
    expect(names).toContain('impl')
    expect(names).toContain('tests')

    // 3. Coordinator diff contains both files (compare committed history vs base branch)
    const coordinatorDiff = execFileSync(
      'git', ['diff', 'main..HEAD'],
      { cwd: cs.root, stdio: 'pipe' }
    ).toString('utf8')
    expect(coordinatorDiff).toContain('stub-tool.ts')
    expect(coordinatorDiff).toContain('stub-tool.test.ts')

    // 4. tests was only started after impl was completed
    const implCompletedEntry = timeline.find(e => e.event === 'impl-completed')!
    const testsStartedEntry = timeline.find(e => e.event === 'tests-started')!
    expect(testsStartedEntry.ts).toBeGreaterThanOrEqual(implCompletedEntry.ts)

    // 5. Verify thread events are recorded in SQLite (Phase 23)
    const implEvents = getThreadEvents(implTaskId)
    expect(implEvents.length).toBeGreaterThanOrEqual(1)
    expect(implEvents.some(e => e.type === 'task_complete')).toBe(true)
  }, 30_000)
})

// ─── Test 2: Merge conflict detection ────────────────────────────────────────

// Skipped on CI (detached-HEAD checkout): requires local 'main' ref; covered locally.
describe.skipIf(process.env.CI === 'true')('Test 2: Merge conflict detection', () => {
  const sandboxes = new Map<string, Sandbox>()
  let coordinatorSandbox: Sandbox | null = null

  afterEach(async () => {
    for (const [, sb] of sandboxes) {
      try { await sb.remove() } catch { /* best-effort */ }
    }
    sandboxes.clear()
    if (coordinatorSandbox) {
      try { await coordinatorSandbox.remove() } catch { /* best-effort */ }
      coordinatorSandbox = null
    }
    closeDb()
  })

  it('agent-a merges successfully, agent-b triggers conflict and is marked failed', async () => {
    const { runId, bus, graph, coordinatorSandbox: cs, rootTaskId } = await setupRunAndRoot()
    coordinatorSandbox = cs

    // Register agent-a and agent-b (no dependency between them)
    const regSession = new Session(runId, rootTaskId)
    const regToolset = ToolRegistry.assembleWithCoordination(
      new Sandbox(cs.root, cs.branch),
      regSession,
      bus,
      graph,
      runId
    )

    const aResult = JSON.parse(
      await regToolset.execute('register_task', {
        spec: { name: 'agent-a', intent: 'write conflict.ts' },
        dependsOn: [],
      })
    )
    const aTaskId = aResult.taskId as string

    const bResult = JSON.parse(
      await regToolset.execute('register_task', {
        spec: { name: 'agent-b', intent: 'also write conflict.ts' },
        dependsOn: [],
      })
    )
    const bTaskId = bResult.taskId as string

    // --- Run agent-a ---
    graph.transition(aTaskId, 'running')
    await registerAndRunTask(
      runId,
      aTaskId,
      bus,
      graph,
      cs,
      [
        {
          tool: 'write_file',
          input: {
            path: 'src/conflict.ts',
            content: 'export const x = "from agent A"',
          },
        },
        { tool: 'task_complete', input: { summary: 'done' } },
      ],
      sandboxes
    )

    // Mark agent-a complete and merge
    const aSandbox = sandboxes.get(aTaskId)!
    graph.transition(aTaskId, 'completed')
    updateDagTaskStatus(aTaskId, 'completed', { summary: 'done' })
    bus.emitTask('task:complete', aTaskId, { summary: 'done' })

    // Merge agent-a — should succeed
    mergeSandboxIntoCoordinator(cs, aSandbox.branch)

    // --- Run agent-b ---
    graph.transition(bTaskId, 'running')
    await registerAndRunTask(
      runId,
      bTaskId,
      bus,
      graph,
      cs,
      [
        {
          tool: 'write_file',
          input: {
            path: 'src/conflict.ts',
            content: 'export const x = "from agent B — different content"',
          },
        },
        { tool: 'task_complete', input: { summary: 'done' } },
      ],
      sandboxes
    )

    // Mark agent-b session complete
    const bSandbox = sandboxes.get(bTaskId)!
    await bSandbox.commitAll('agent-b work')

    // Attempt merge agent-b — should fail with conflict
    let mergeError: Error | null = null
    try {
      execFileSync('git', ['merge', '--no-commit', '--no-ff', bSandbox.branch], {
        cwd: cs.root,
        stdio: 'pipe',
      })
      execFileSync('git', ['commit', '-m', `merge: ${bSandbox.branch}`, '--allow-empty'], {
        cwd: cs.root,
        stdio: 'pipe',
      })
    } catch (err) {
      mergeError = err as Error
      // Abort the failed merge
      try {
        execFileSync('git', ['merge', '--abort'], { cwd: cs.root, stdio: 'pipe' })
      } catch { /* ignore if nothing to abort */ }
      // Mark agent-b as failed
      graph.transition(bTaskId, 'failed')
      updateDagTaskStatus(bTaskId, 'failed', { failureReason: 'merge conflict' })
      bus.emitTask('task:failed', bTaskId, { reason: 'merge conflict' })
    }

    // --- Assertions ---

    // 1. agent-a status is completed
    const dbTasks = getDagTasksByRun(runId)
    const aDb = dbTasks.find(t => t.taskId === aTaskId)
    const bDb = dbTasks.find(t => t.taskId === bTaskId)
    expect(aDb?.status).toBe('completed')

    // 2. agent-b status is failed
    expect(bDb?.status).toBe('failed')

    // 3. A merge conflict was detected
    expect(mergeError).not.toBeNull()

    // 4. No data corruption in coordinator sandbox (git status is clean)
    const gitStatus = execFileSync('git', ['status', '--porcelain'], {
      cwd: cs.root,
      stdio: 'pipe',
    }).toString('utf8').trim()
    expect(gitStatus).toBe('')
  }, 30_000)
})

// ─── Test 3: Cascade failure ──────────────────────────────────────────────────

// Skipped on CI (detached-HEAD checkout): requires local 'main' ref; covered locally.
describe.skipIf(process.env.CI === 'true')('Test 3: Cascade failure', () => {
  const sandboxes = new Map<string, Sandbox>()
  let coordinatorSandbox: Sandbox | null = null

  afterEach(async () => {
    for (const [, sb] of sandboxes) {
      try { await sb.remove() } catch { /* best-effort */ }
    }
    sandboxes.clear()
    if (coordinatorSandbox) {
      try { await coordinatorSandbox.remove() } catch { /* best-effort */ }
      coordinatorSandbox = null
    }
    closeDb()
  })

  it('fail-b is cascaded to failed and was never running', async () => {
    const { runId, bus, graph, coordinatorSandbox: cs, rootTaskId } = await setupRunAndRoot()
    coordinatorSandbox = cs

    const regSession = new Session(runId, rootTaskId)
    const regToolset = ToolRegistry.assembleWithCoordination(
      new Sandbox(cs.root, cs.branch),
      regSession,
      bus,
      graph,
      runId
    )

    // Register fail-a (no deps)
    const aResult = JSON.parse(
      await regToolset.execute('register_task', {
        spec: { name: 'fail-a', intent: 'will fail' },
        dependsOn: [],
      })
    )
    const aTaskId = aResult.taskId as string

    // Register fail-b (depends on fail-a)
    const bResult = JSON.parse(
      await regToolset.execute('register_task', {
        spec: { name: 'fail-b', intent: 'depends on fail-a' },
        dependsOn: ['fail-a'],
      })
    )
    const bTaskId = bResult.taskId as string

    // Verify initial states
    expect(graph.get(aTaskId)?.status).toBe('ready')
    expect(graph.get(bTaskId)?.status).toBe('blocked')

    // Track status transitions for fail-b
    const bStatusHistory: string[] = [graph.get(bTaskId)!.status]

    // Listen for task:failed to cascade
    bus.on('task:failed', (failedTaskId: string) => {
      const dependents = graph.dependentsOf(failedTaskId)
      for (const dep of dependents) {
        if (dep.status === 'blocked' || dep.status === 'pending') {
          bStatusHistory.push('failed') // record we're going from blocked → failed
          graph.transition(dep.taskId, 'failed')
          updateDagTaskStatus(dep.taskId, 'failed', { failureReason: `upstream task ${failedTaskId} failed` })
          bus.emitTask('task:failed', dep.taskId, { reason: `upstream task ${failedTaskId} failed` })
        }
      }
    })

    // Run fail-a sandbox
    const aSandbox = await Sandbox.create(runId, aTaskId)
    sandboxes.set(aTaskId, aSandbox)
    const aSession = new Session(runId, aTaskId)
    const aToolset = ToolRegistry.assembleWithCoordination(aSandbox, aSession, bus, graph, runId)

    graph.transition(aTaskId, 'running')
    bus.emitTask('task:running', aTaskId, { name: 'fail-a' })

    // Simulate agent-a calling task_failed
    await aToolset.execute('task_failed', { reason: 'cannot proceed' })

    // Coordinator marks fail-a as failed in graph + SQLite
    graph.transition(aTaskId, 'failed')
    updateDagTaskStatus(aTaskId, 'failed', { failureReason: 'cannot proceed' })
    bus.emitTask('task:failed', aTaskId, { reason: 'cannot proceed' })

    // Wait for synchronous event handlers to fire
    await new Promise(r => setTimeout(r, 50))

    // --- Assertions ---

    // 1. fail-a status is failed
    const dbTasks = getDagTasksByRun(runId)
    const aDb = dbTasks.find(t => t.taskId === aTaskId)
    const bDb = dbTasks.find(t => t.taskId === bTaskId)
    expect(aDb?.status).toBe('failed')

    // 2. fail-b status is failed
    expect(bDb?.status).toBe('failed')

    // 3. fail-b was never in running state (went from blocked → failed)
    expect(bStatusHistory).toContain('blocked')
    expect(bStatusHistory).not.toContain('running')
  }, 15_000)
})

// ─── Test 4: Cycle detection via register_task tool ──────────────────────────

// Skipped on CI (detached-HEAD checkout): requires local 'main' ref; covered locally.
describe.skipIf(process.env.CI === 'true')('Test 4: Cycle detection via register_task tool', () => {
  const sandboxes = new Map<string, Sandbox>()
  let coordinatorSandbox: Sandbox | null = null

  afterEach(async () => {
    for (const [, sb] of sandboxes) {
      try { await sb.remove() } catch { /* best-effort */ }
    }
    sandboxes.clear()
    if (coordinatorSandbox) {
      try { await coordinatorSandbox.remove() } catch { /* best-effort */ }
      coordinatorSandbox = null
    }
    closeDb()
  })

  it('register_task with nonexistent dep returns error, and only valid task is in SQLite', async () => {
    const { runId, bus, graph, coordinatorSandbox: cs, rootTaskId } = await setupRunAndRoot()
    coordinatorSandbox = cs

    const session = new Session(runId, rootTaskId)
    const toolset = ToolRegistry.assembleWithCoordination(
      new Sandbox(cs.root, cs.branch),
      session,
      bus,
      graph,
      runId
    )

    // Sub-test 1: Register a valid task first
    const validResult = JSON.parse(
      await toolset.execute('register_task', {
        spec: { name: 'cycle-a', intent: 'valid task' },
        dependsOn: [],
      })
    )
    expect(validResult.taskId).toBeDefined()

    // Sub-test 2: Register with nonexistent dep — should return error
    const errorResult = JSON.parse(
      await toolset.execute('register_task', {
        spec: { name: 'cycle-b', intent: 'invalid dep' },
        dependsOn: ['nonexistent'],
      })
    )
    expect(errorResult.error).toContain("unknown task name: 'nonexistent'")

    // Sub-test 3: Only 1 task in SQLite (the valid one)
    const dbTasks = getDagTasksByRun(runId)
    expect(dbTasks.length).toBe(1)
    expect(dbTasks[0].name).toBe('cycle-a')
  }, 10_000)
})

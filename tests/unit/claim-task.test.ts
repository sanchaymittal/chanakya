import { describe, it, expect, afterAll } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import { RunBus } from '../../src/runtime/run-bus'
import { TaskGraph } from '../../src/runtime/task-graph'
import { makeClaimTask } from '../../src/tools/claim-task'
import { makeRegisterTask } from '../../src/tools/register-task'
import {
  closeDb,
  createRun,
  createThread,
  getDagTaskById,
  insertDagTask,
  updateDagTaskStatus,
} from '../../src/memory/sqlite'
import { Session } from '../../src/runtime/session'

afterAll(() => closeDb())

function makeCtx(runId: string, taskId?: string) {
  const id = taskId ?? uuidv4()
  createThread(id, runId, null, 'auto')
  const session = new Session(runId, id)
  return { sandboxRoot: '/tmp', session }
}

function setupRun() {
  const runId = uuidv4()
  createRun(runId, 'claim-task-test')
  const bus = new RunBus(runId)
  const graph = new TaskGraph()
  return { runId, bus, graph }
}

describe('claim_task — success path', () => {
  it('returns ok=true and transitions task to running', async () => {
    const { runId, bus, graph } = setupRun()
    const reg = makeRegisterTask(bus, graph, runId)
    const claim = makeClaimTask(bus, graph)
    const ctx = makeCtx(runId)

    const { taskId } = JSON.parse(
      await reg({ spec: { name: 'claimable', intent: 'do work' }, dependsOn: [] }, ctx)
    )
    expect(graph.get(taskId)?.status).toBe('ready')

    const result = JSON.parse(await claim({ taskId }, ctx))
    expect(result.ok).toBe(true)
    expect(result.taskId).toBe(taskId)

    // In-memory graph updated
    expect(graph.get(taskId)?.status).toBe('running')

    // SQL updated
    const row = getDagTaskById(taskId)
    expect(row?.status).toBe('running')
  })

  it('emits task:running on bus', async () => {
    const { runId, bus, graph } = setupRun()
    const reg = makeRegisterTask(bus, graph, runId)
    const claim = makeClaimTask(bus, graph)
    const ctx = makeCtx(runId)

    const { taskId } = JSON.parse(
      await reg({ spec: { name: 'bus-claim', intent: 'emit check' }, dependsOn: [] }, ctx)
    )

    const events: string[] = []
    bus.on('task:running', () => events.push('task:running'))

    await claim({ taskId }, ctx)
    expect(events).toContain('task:running')
  })
})

describe('claim_task — race condition (two siblings)', () => {
  it('only one caller wins when both race on the same task', async () => {
    const { runId, bus, graph } = setupRun()
    const reg = makeRegisterTask(bus, graph, runId)
    const claim = makeClaimTask(bus, graph)
    const ctx = makeCtx(runId)

    const { taskId } = JSON.parse(
      await reg({ spec: { name: 'race-target', intent: 'one winner' }, dependsOn: [] }, ctx)
    )

    // Both siblings call concurrently — better-sqlite3 serializes, exactly one should win
    const [r1, r2] = await Promise.all([
      claim({ taskId }, ctx),
      claim({ taskId }, ctx),
    ])

    const results = [JSON.parse(r1), JSON.parse(r2)]
    const winners = results.filter(r => r.ok === true)
    const losers = results.filter(r => r.ok === false)

    expect(winners.length).toBe(1)
    expect(losers.length).toBe(1)

    // Loser gets a clear reason (the task is already 'running')
    expect(losers[0].reason).toBe('running')
    expect(losers[0].taskId).toBe(taskId)
  })
})

describe('claim_task — invalid state refusals', () => {
  it('returns ok=false with reason=running when task already running', async () => {
    const { runId, bus, graph } = setupRun()
    const reg = makeRegisterTask(bus, graph, runId)
    const claim = makeClaimTask(bus, graph)
    const ctx = makeCtx(runId)

    const { taskId } = JSON.parse(
      await reg({ spec: { name: 'already-running', intent: 'x' }, dependsOn: [] }, ctx)
    )
    // Claim once (success)
    await claim({ taskId }, ctx)
    // Claim again — already running
    const result = JSON.parse(await claim({ taskId }, ctx))
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('running')
  })

  it('returns ok=false with reason=completed when task is done', async () => {
    const { runId, bus, graph } = setupRun()
    const reg = makeRegisterTask(bus, graph, runId)
    const claim = makeClaimTask(bus, graph)
    const ctx = makeCtx(runId)

    const { taskId } = JSON.parse(
      await reg({ spec: { name: 'already-done', intent: 'x' }, dependsOn: [] }, ctx)
    )
    // Mark it completed in SQL directly
    updateDagTaskStatus(taskId, 'completed', { summary: 'done' })
    // Also in graph
    graph.transition(taskId, 'completed')

    const result = JSON.parse(await claim({ taskId }, ctx))
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('completed')
  })

  it('returns ok=false with reason=unknown for nonexistent taskId', async () => {
    const { runId, bus, graph } = setupRun()
    const claim = makeClaimTask(bus, graph)
    const ctx = makeCtx(runId)

    const result = JSON.parse(await claim({ taskId: uuidv4() }, ctx))
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('unknown')
  })

  it('returns ok=false with reason=failed when task has failed', async () => {
    const { runId, bus, graph } = setupRun()
    const reg = makeRegisterTask(bus, graph, runId)
    const claim = makeClaimTask(bus, graph)
    const ctx = makeCtx(runId)

    const { taskId } = JSON.parse(
      await reg({ spec: { name: 'already-failed', intent: 'x' }, dependsOn: [] }, ctx)
    )
    updateDagTaskStatus(taskId, 'failed', { failureReason: 'oops' })
    graph.transition(taskId, 'failed')

    const result = JSON.parse(await claim({ taskId }, ctx))
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('failed')
  })

  it('returns ok=false when task is blocked (has unmet deps)', async () => {
    const { runId, bus, graph } = setupRun()
    const reg = makeRegisterTask(bus, graph, runId)
    const claim = makeClaimTask(bus, graph)
    const ctx = makeCtx(runId)

    // Register parent (ready) + child (blocked on parent)
    await reg({ spec: { name: 'parent-b', intent: 'x' }, dependsOn: [] }, ctx)
    const { taskId: blockedId } = JSON.parse(
      await reg({ spec: { name: 'blocked-child', intent: 'y' }, dependsOn: ['parent-b'] }, ctx)
    )

    const result = JSON.parse(await claim({ taskId: blockedId }, ctx))
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('blocked')
  })
})

describe('ToolRegistry.assembleWithCoordination includes claim_task', () => {
  it('produces a ToolSet with 14 tools including claim_task', async () => {
    const { ToolRegistry } = await import('../../src/runtime/tool-registry')
    const { Sandbox } = await import('../../src/runtime/sandbox')
    const { Session } = await import('../../src/runtime/session')
    const fs = await import('fs')
    const os = await import('os')
    const path = await import('path')

    const runId = uuidv4()
    const session = new Session(runId, uuidv4())
    const bus = new RunBus(runId)
    const graph = new TaskGraph()
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-claim-'))
    const fakeSandbox = new Sandbox(tmpDir, 'fake/branch')

    const toolset = ToolRegistry.assembleWithCoordination(fakeSandbox, session, bus, graph, runId)
    const names = toolset.definitions().map((d: { name: string }) => d.name)

    expect(names).toContain('claim_task')
    expect(names.length).toBe(14)

    fs.rmSync(tmpDir, { recursive: true, force: true })
  })
})

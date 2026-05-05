import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../src/memory/sqlite', () => ({
  createRun: vi.fn(),
  createThread: vi.fn(),
  updateThreadStatus: vi.fn(),
  getRunThreads: vi.fn().mockReturnValue([]),
  getThreadEvents: vi.fn().mockReturnValue([]),
  insertDagTask: vi.fn(),
  updateDagTaskStatus: vi.fn(),
  appendEvent: vi.fn(),
  insertContextEdge: vi.fn(),
  updateRunState: vi.fn(),
  closeDb: vi.fn(),
  getDb: vi.fn(),
}))

vi.mock('../../src/observability/observer-server', () => ({
  ObserverServer: vi.fn().mockImplementation(() => ({
    start: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
  })),
}))

import { RunCoordinator } from '../../src/coordinator/run-coordinator'

describe('RunCoordinator.cancel', () => {
  let coord: RunCoordinator

  beforeEach(async () => {
    vi.clearAllMocks()
    coord = new RunCoordinator()
    await coord.initialize({ runId: 'r1', intent: 'test', baseBranch: 'main' })
  })

  it('returns empty list when no tasks running', async () => {
    const cancelled = await coord.cancel({ runId: 'r1' })
    expect(cancelled).toEqual([])
  })

  it('marks running tasks as cancelled', async () => {
    const graph = coord.taskGraph()
    graph.add('t1', { name: 't1', intent: 'do', agent: 'auto' as const, parentThreadId: undefined } as never, [])
    graph.transition('t1', 'running')

    const cancelled = await coord.cancel({ runId: 'r1', reason: 'user-cancel' })
    expect(cancelled).toContain('t1')
    expect(graph.get('t1')!.status).toBe('cancelled')
    expect(graph.get('t1')!.failureReason).toBe('user-cancel')
  })

  it('cancels a specific task by taskId', async () => {
    const graph = coord.taskGraph()
    graph.add('a', { name: 'a', intent: 'a', agent: 'auto' as const, parentThreadId: undefined } as never, [])
    graph.transition('a', 'running')
    graph.add('b', { name: 'b', intent: 'b', agent: 'auto' as const, parentThreadId: undefined } as never, [])
    graph.transition('b', 'running')

    const cancelled = await coord.cancel({ runId: 'r1', taskId: 'a' })
    expect(cancelled).toEqual(['a'])
    expect(graph.get('a')!.status).toBe('cancelled')
    expect(graph.get('b')!.status).toBe('running')
  })

  it('skips already-terminal tasks (completed/failed/cancelled)', async () => {
    const graph = coord.taskGraph()
    graph.add('t1', { name: 't1', intent: 'do', agent: 'auto' as const, parentThreadId: undefined } as never, [])
    graph.transition('t1', 'completed')

    const cancelled = await coord.cancel({ runId: 'r1' })
    expect(cancelled).toEqual([])
    expect(graph.get('t1')!.status).toBe('completed')
  })

  it('uses default reason when none provided', async () => {
    const graph = coord.taskGraph()
    graph.add('t1', { name: 't1', intent: 'do', agent: 'auto' as const, parentThreadId: undefined } as never, [])
    graph.transition('t1', 'running')

    await coord.cancel({ runId: 'r1' })
    expect(graph.get('t1')!.failureReason).toBe('cancelled')
  })
})

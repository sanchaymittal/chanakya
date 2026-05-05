import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ChanakayaStdioServer } from '../../../src/runtime/chanakaya-stdio-server'
import { RunCoordinator } from '../../../src/coordinator/run-coordinator'

vi.mock('../../../src/coordinator/run-coordinator')
vi.mock('../../../src/memory/sqlite', () => ({
  createRun: vi.fn(),
  createThread: vi.fn(),
  updateThreadStatus: vi.fn(),
  getRunThreads: vi.fn().mockReturnValue([]),
  getThreadEvents: vi.fn().mockReturnValue([]),
}))

import { dispatchTool } from '../../../src/runtime/mcp-tools/dispatch'

const fakeSpawnResult = {
  taskId: 'task-1',
  status: 'success' as const,
  prUrl: 'https://github.com/o/r/pull/1',
  diff: 'diff x',
  summary: 'done',
  artifacts: [],
  costUsd: 0.05,
  durationMs: 1234,
  agentChain: ['gemini'],
}

function makeCoordinatorMock() {
  const coordinatorInstance = {
    initialize: vi.fn().mockResolvedValue(undefined),
    spawnTask: vi.fn().mockResolvedValue(fakeSpawnResult),
    taskGraph: vi.fn().mockReturnValue({ allNodes: vi.fn().mockReturnValue([]) }),
  }
  // Must use function syntax so new RunCoordinator() works as a constructor
  vi.mocked(RunCoordinator).mockImplementation(function () {
    return coordinatorInstance as unknown as RunCoordinator
  } as unknown as new () => RunCoordinator)
  return coordinatorInstance
}

describe('dispatch tool', () => {
  let server: ChanakayaStdioServer
  let coord: ReturnType<typeof makeCoordinatorMock>
  beforeEach(() => {
    vi.clearAllMocks()
    coord = makeCoordinatorMock()
    server = new ChanakayaStdioServer()
  })

  it('exposes def with name=dispatch', () => {
    expect(dispatchTool.def.name).toBe('dispatch')
    expect(dispatchTool.def.inputSchema.required).toContain('intent')
  })

  it('returns runId, taskId, and full task summary in one call', async () => {
    const handler = dispatchTool.makeHandler(server)
    const result = JSON.parse(await handler({ intent: 'add validation', publishMode: 'pr' }))
    expect(result.status).toBe('success')
    expect(result.runId).toMatch(/^[0-9a-f-]{36}$/)
    expect(result.taskId).toBe('task-1')
    expect(result.prUrl).toBe('https://github.com/o/r/pull/1')
    expect(result.costUsd).toBe(0.05)
  })

  it('rejects empty intent', async () => {
    const handler = dispatchTool.makeHandler(server)
    const result = JSON.parse(await handler({ intent: '' }))
    expect(result.status).toBe('failure')
    expect(result.error).toMatch(/intent is required/)
  })

  it('passes agent through to spawnTask', async () => {
    const handler = dispatchTool.makeHandler(server)
    await handler({ intent: 'fix bug', agent: 'gemini' })
    expect(coord.spawnTask).toHaveBeenCalledWith(
      expect.objectContaining({ agentType: 'gemini' }),
    )
  })

  it('defaults publishMode=pr when not specified', async () => {
    const handler = dispatchTool.makeHandler(server)
    await handler({ intent: 'fix bug' })
    expect(coord.spawnTask).toHaveBeenCalledWith(
      expect.objectContaining({ publishMode: 'pr' }),
    )
  })

  it('accepts effort and skill params', async () => {
    const handler = dispatchTool.makeHandler(server)
    const result = JSON.parse(await handler({ intent: 'fix bug', effort: 'high', skill: 'code-reviewer' }))
    expect(result.status).toBe('success')
  })
})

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

import { cancelTool } from '../../../src/runtime/mcp-tools/cancel'

function makeCoordinatorMock() {
  const inst = {
    initialize: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn().mockResolvedValue(['t1', 't2']),
    taskGraph: vi.fn().mockReturnValue({ allNodes: vi.fn().mockReturnValue([]) }),
  }
  vi.mocked(RunCoordinator).mockImplementation(function () {
    return inst as unknown as RunCoordinator
  } as unknown as new () => RunCoordinator)
  return inst
}

describe('cancel MCP tool', () => {
  let server: ChanakayaStdioServer
  beforeEach(() => {
    vi.clearAllMocks()
    makeCoordinatorMock()
    server = new ChanakayaStdioServer()
  })

  it('exposes def with name=cancel', () => {
    expect(cancelTool.def.name).toBe('cancel')
    expect(cancelTool.def.inputSchema.required).toEqual(['runId'])
  })

  it('returns failure for unknown runId', async () => {
    const handler = cancelTool.makeHandler(server)
    const result = JSON.parse(await handler({ runId: 'nope' }))
    expect(result.status).toBe('failure')
    expect(result.error).toMatch(/run not found/)
  })

  it('rejects empty runId', async () => {
    const handler = cancelTool.makeHandler(server)
    const result = JSON.parse(await handler({ runId: '' }))
    expect(result.status).toBe('failure')
    expect(result.error).toMatch(/runId is required/)
  })

  it('calls coordinator.cancel and returns cancelledTaskIds', async () => {
    const coord = { cancel: vi.fn().mockResolvedValue(['t1', 't2']) }
    server.coordinators().set('r1', coord as never)
    const handler = cancelTool.makeHandler(server)
    const result = JSON.parse(await handler({ runId: 'r1', reason: 'user-cancel' }))
    expect(result.status).toBe('success')
    expect(result.cancelledTaskIds).toEqual(['t1', 't2'])
    expect(coord.cancel).toHaveBeenCalledWith({ runId: 'r1', taskId: undefined, reason: 'user-cancel' })
  })

  it('passes taskId through to coordinator.cancel', async () => {
    const coord = { cancel: vi.fn().mockResolvedValue(['ta']) }
    server.coordinators().set('r1', coord as never)
    const handler = cancelTool.makeHandler(server)
    await handler({ runId: 'r1', taskId: 'ta' })
    expect(coord.cancel).toHaveBeenCalledWith({ runId: 'r1', taskId: 'ta', reason: undefined })
  })
})

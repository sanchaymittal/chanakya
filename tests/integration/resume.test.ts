import { describe, it, expect, afterEach, vi } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import { resume } from '../../src/core/orchestrator'
import { createRun, insertDagTask, getRun, closeDb, updateRunState as sqliteUpdateRunState } from '../../src/memory/sqlite'
import { Sandbox } from '../../src/runtime/sandbox'
import { RunCoordinator } from '../../src/coordinator/run-coordinator'

vi.mock('../../src/coordinator/run-coordinator')

describe('Orchestrator resume', () => {
  afterEach(() => {
    closeDb()
    vi.restoreAllMocks()
  })

  it('resumes a run and advances states correctly', async () => {
    const runId = uuidv4()
    createRun(runId, 'test resume', 'main')
    sqliteUpdateRunState(runId, 'executing')

    const mockResume = vi.fn().mockResolvedValue({ runId, finalStatus: 'success' })
    vi.mocked(RunCoordinator).prototype.resume = mockResume

    const result = await resume(runId, { skipReview: true })

    expect(result.status).toBe('success')
    expect(result.finalState).toBe('completed')
    expect(mockResume).toHaveBeenCalledWith(runId)
    
    const updated = getRun(runId)
    expect(updated?.state).toBe('completed')
  })

  it('handles failure during resume', async () => {
    const runId = uuidv4()
    createRun(runId, 'test fail resume', 'main')
    sqliteUpdateRunState(runId, 'executing')

    const mockResume = vi.fn().mockResolvedValue({ runId, finalStatus: 'failure' })
    vi.mocked(RunCoordinator).prototype.resume = mockResume

    const result = await resume(runId)

    expect(result.status).toBe('failure')
    expect(result.finalState).toBe('failed')
  })
})

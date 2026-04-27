import { describe, it, expect, vi } from 'vitest'
import { resumeCommand } from '../../src/cli/commands/run'
import * as orchestrator from '../../src/core/orchestrator'

describe('resumeCommand', () => {
  it('calls resume() with runId and skipReview option', async () => {
    const spy = vi.spyOn(orchestrator, 'resume').mockResolvedValue({
      runId: 'run-123',
      finalState: 'completed',
      status: 'success',
      summary: 'test intent',
    })

    // Suppress console output
    const origLog = console.log
    console.log = vi.fn()

    await resumeCommand('run-123', { skipReview: true })

    console.log = origLog

    expect(spy).toHaveBeenCalledWith('run-123', { skipReview: true })
    spy.mockRestore()
  })

  it('calls resume() with skipReview false by default', async () => {
    const spy = vi.spyOn(orchestrator, 'resume').mockResolvedValue({
      runId: 'run-456',
      finalState: 'completed',
      status: 'success',
      summary: 'test intent',
    })

    const origLog = console.log
    console.log = vi.fn()

    await resumeCommand('run-456')

    console.log = origLog

    expect(spy).toHaveBeenCalledWith('run-456', { skipReview: undefined })
    spy.mockRestore()
  })
})

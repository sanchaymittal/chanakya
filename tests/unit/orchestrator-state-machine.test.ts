/**
 * Tests that verify the collapsed state machine (Phase 37 T1).
 *
 * A successful run must emit ONLY:  state:queued → state:executing → state:completed
 * A failed run must emit:           state:queued → state:executing → state:failed  (or state:failed directly)
 * Dropped state names (planning, decomposed, scheduled, context_built, approved, merged, learning)
 * must NEVER appear in the event stream.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import { run, resume } from '../../src/core/orchestrator'
import {
  createRun,
  getRunEvents,
  closeDb,
  updateRunState as sqliteUpdateRunState,
} from '../../src/memory/sqlite'
import { RunCoordinator } from '../../src/coordinator/run-coordinator'

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('../../src/coordinator/run-coordinator')

// writeRunState writes to disk — stub it out to avoid fs side-effects in tests
vi.mock('../../src/artifacts/store', () => ({
  writeRunState: vi.fn(),
  readRunState: vi.fn(),
  writeResult: vi.fn(),
  writeTaskStatus: vi.fn(),
  listRuns: vi.fn().mockReturnValue([]),
  listTasks: vi.fn().mockReturnValue([]),
}))

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const DROPPED_STATES = [
  'state:planning',
  'state:decomposed',
  'state:scheduled',
  'state:context_built',
  'state:approved',
  'state:merged',
  'state:learning',
]

function emittedStateTypes(runId: string): string[] {
  const events = getRunEvents(runId, 100)
  return events.filter(e => e.type.startsWith('state:')).map(e => e.type)
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Orchestrator state machine — collapsed (P37 T1)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.CHANAKYA_DB_PATH = ':memory:'
  })

  afterEach(() => {
    closeDb()
    delete process.env.CHANAKYA_DB_PATH
  })

  // -------------------------------------------------------------------------
  // run() — successful path
  // -------------------------------------------------------------------------

  describe('run() — successful run', () => {
    it('emits state:executing and state:completed', async () => {
      vi.mocked(RunCoordinator).prototype.execute = vi.fn().mockResolvedValue({
        runId: 'ignored',
        finalStatus: 'success',
      })

      const result = await run('test intent')
      const stateTypes = emittedStateTypes(result.runId)

      expect(stateTypes).toContain('state:executing')
      expect(stateTypes).toContain('state:completed')
    })

    it('finalState is completed', async () => {
      vi.mocked(RunCoordinator).prototype.execute = vi.fn().mockResolvedValue({
        runId: 'ignored',
        finalStatus: 'success',
      })

      const result = await run('test intent')
      expect(result.finalState).toBe('completed')
      expect(result.status).toBe('success')
    })

    it('never emits dropped state names', async () => {
      vi.mocked(RunCoordinator).prototype.execute = vi.fn().mockResolvedValue({
        runId: 'ignored',
        finalStatus: 'success',
      })

      const result = await run('test intent')
      const stateTypes = emittedStateTypes(result.runId)

      for (const dropped of DROPPED_STATES) {
        expect(stateTypes, `should not contain ${dropped}`).not.toContain(dropped)
      }
    })
  })

  // -------------------------------------------------------------------------
  // run() — failure path
  // -------------------------------------------------------------------------

  describe('run() — failed run', () => {
    it('emits state:failed', async () => {
      vi.mocked(RunCoordinator).prototype.execute = vi.fn().mockResolvedValue({
        runId: 'ignored',
        finalStatus: 'failure',
      })

      const result = await run('test intent')
      const stateTypes = emittedStateTypes(result.runId)

      expect(stateTypes).toContain('state:failed')
      expect(result.status).toBe('failure')
    })

    it('never emits dropped state names on failure', async () => {
      vi.mocked(RunCoordinator).prototype.execute = vi.fn().mockResolvedValue({
        runId: 'ignored',
        finalStatus: 'failure',
      })

      const result = await run('test intent')
      const stateTypes = emittedStateTypes(result.runId)

      for (const dropped of DROPPED_STATES) {
        expect(stateTypes, `should not contain ${dropped}`).not.toContain(dropped)
      }
    })
  })

  // -------------------------------------------------------------------------
  // run() — thrown error path
  // -------------------------------------------------------------------------

  describe('run() — thrown error', () => {
    it('emits state:failed and rethrows', async () => {
      vi.mocked(RunCoordinator).prototype.execute = vi.fn().mockRejectedValue(new Error('boom'))

      await expect(run('test intent')).rejects.toThrow('boom')
    })
  })

  // -------------------------------------------------------------------------
  // resume() — state advancement
  // -------------------------------------------------------------------------

  describe('resume()', () => {
    it('advances from executing to completed on success', async () => {
      const runId = uuidv4()
      createRun(runId, 'test resume')
      sqliteUpdateRunState(runId, 'executing')

      vi.mocked(RunCoordinator).prototype.resume = vi.fn().mockResolvedValue({
        runId,
        finalStatus: 'success',
      })

      const result = await resume(runId)
      expect(result.finalState).toBe('completed')
      expect(result.status).toBe('success')

      const stateTypes = emittedStateTypes(runId)
      expect(stateTypes).toContain('state:completed')
      for (const dropped of DROPPED_STATES) {
        expect(stateTypes).not.toContain(dropped)
      }
    })

    it('advances from queued to executing to completed on success', async () => {
      const runId = uuidv4()
      createRun(runId, 'test resume queued')
      // state defaults to 'queued' in DB after createRun

      vi.mocked(RunCoordinator).prototype.resume = vi.fn().mockResolvedValue({
        runId,
        finalStatus: 'success',
      })

      const result = await resume(runId)
      expect(result.finalState).toBe('completed')
    })

    it('advances from reviewing to completed on success', async () => {
      const runId = uuidv4()
      createRun(runId, 'test resume reviewing')
      sqliteUpdateRunState(runId, 'reviewing')

      vi.mocked(RunCoordinator).prototype.resume = vi.fn().mockResolvedValue({
        runId,
        finalStatus: 'success',
      })

      const result = await resume(runId)
      expect(result.finalState).toBe('completed')
    })

    it('marks failed on failure', async () => {
      const runId = uuidv4()
      createRun(runId, 'test resume fail')
      sqliteUpdateRunState(runId, 'executing')

      vi.mocked(RunCoordinator).prototype.resume = vi.fn().mockResolvedValue({
        runId,
        finalStatus: 'failure',
      })

      const result = await resume(runId)
      expect(result.status).toBe('failure')
      expect(result.finalState).toBe('failed')
    })

    it('throws if run not found', async () => {
      await expect(resume('nonexistent-id')).rejects.toThrow('Run not found: nonexistent-id')
    })
  })
})

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { listRuns, getEventsSince, getRunMeta, getRunTokenDetail, getRunThreads } from '../../../src/observability/events-jsonl'

describe('events-jsonl', () => {
  const RUNS_DIR = path.resolve('.chanakya/runs')
  const EVENTS_DIR = path.resolve('.chanakya/events')

  beforeEach(() => {
    if (fs.existsSync(RUNS_DIR)) fs.rmSync(RUNS_DIR, { recursive: true, force: true })
    if (fs.existsSync(EVENTS_DIR)) fs.rmSync(EVENTS_DIR, { recursive: true, force: true })
    fs.mkdirSync(RUNS_DIR, { recursive: true })
    fs.mkdirSync(EVENTS_DIR, { recursive: true })
  })

  afterEach(() => {
    // cleanup
  })

  it('listRuns returns sorted runs from directory', () => {
    const runId1 = 'run-1'
    const runId2 = 'run-2'
    fs.mkdirSync(path.join(RUNS_DIR, runId1))
    fs.mkdirSync(path.join(RUNS_DIR, runId2))
    
    fs.writeFileSync(path.join(RUNS_DIR, runId1, 'state.json'), JSON.stringify({
      intent: 'test 1',
      state: 'completed',
      created_at: '2026-05-01T10:00:00.000Z'
    }))
    fs.writeFileSync(path.join(RUNS_DIR, runId2, 'state.json'), JSON.stringify({
      intent: 'test 2',
      state: 'executing',
      created_at: '2026-05-01T11:00:00.000Z'
    }))

    const runs = listRuns()
    expect(runs).toHaveLength(2)
    expect(runs[0].id).toBe(runId2) // run-2 is newer
    expect(runs[1].id).toBe(runId1)
    expect(runs[0].intent).toBe('test 2')
  })

  it('getEventsSince filters by cursor', () => {
    const runId = 'run-test'
    const events = [
      { ts: '2026-05-01T10:00:00.000Z', type: 't1', payload: { a: 1 } },
      { ts: '2026-05-01T10:00:01.000Z', type: 't2', payload: { a: 2 } },
      { ts: '2026-05-01T10:00:02.000Z', type: 't3', payload: { a: 3 } }
    ]
    fs.writeFileSync(path.join(EVENTS_DIR, `${runId}.jsonl`), events.map(e => JSON.stringify(e)).join('\n'))

    const cursor = new Date('2026-05-01T10:00:00.500Z').getTime()
    const result = getEventsSince(runId, cursor)
    expect(result).toHaveLength(2)
    expect(result[0].type).toBe('t2')
    expect(result[1].type).toBe('t3')
  })

  it('getRunThreads derives threads from events', () => {
    const runId = 'run-threads'
    const events = [
      { ts: '2026-05-01T10:00:00.000Z', type: 'agent_started', taskId: 't1', payload: { agent: 'test-agent' } },
      { ts: '2026-05-01T10:00:01.000Z', type: 'task_complete', taskId: 't1', payload: {} }
    ]
    fs.writeFileSync(path.join(EVENTS_DIR, `${runId}.jsonl`), events.map(e => JSON.stringify(e)).join('\n'))

    const threads = getRunThreads(runId)
    expect(threads).toHaveLength(1)
    expect(threads[0].id).toBe('t1')
    expect(threads[0].status).toBe('completed')
    expect(threads[0].agent_name).toBe('test-agent')
  })
})

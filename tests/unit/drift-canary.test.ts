import { describe, it, expect, vi, afterEach, afterAll } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import os from 'os'
import fs from 'fs'
import path from 'path'
import { assertDriftCanary } from '../../src/runtime/drift-canary'
import {
  closeDb,
  createRun,
  insertDagTask,
  updateDagTaskStatus,
} from '../../src/memory/sqlite'
import { TaskGraph } from '../../src/runtime/task-graph'

afterAll(() => closeDb())

function makeTmpEventsDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-canary-'))
}

function writeTaskCompleteEvents(runId: string, eventsDir: string, count: number): void {
  const file = path.join(eventsDir, `${runId}.jsonl`)
  for (let i = 0; i < count; i++) {
    const event = {
      runId,
      threadId: uuidv4(),
      taskId: uuidv4(),
      type: 'task_complete',
      payload: {},
      ts: new Date().toISOString(),
    }
    fs.appendFileSync(file, JSON.stringify(event) + '\n', 'utf8')
  }
}

/**
 * Write multiple task_complete events all sharing the same taskId.
 * Used to test F-15 deduplication — these should count as 1 unique completion.
 */
function writeTaskCompleteEventsForSameId(
  runId: string,
  eventsDir: string,
  taskId: string,
  count: number
): void {
  const file = path.join(eventsDir, `${runId}.jsonl`)
  for (let i = 0; i < count; i++) {
    const event = {
      runId,
      threadId: uuidv4(),
      taskId,
      type: 'task_complete',
      payload: {},
      ts: new Date().toISOString(),
    }
    fs.appendFileSync(file, JSON.stringify(event) + '\n', 'utf8')
  }
}

function insertCompletedDagTask(runId: string): void {
  const graph = new TaskGraph()
  const taskId = uuidv4()
  graph.add(taskId, { name: `task-${taskId.slice(0, 8)}`, intent: 'x' }, [])
  graph.transition(taskId, 'ready')
  const node = graph.get(taskId)!
  insertDagTask({ ...node, createdAt: Date.now(), updatedAt: Date.now() }, runId)
  updateDagTaskStatus(taskId, 'completed', { summary: 'done' })
}

describe('assertDriftCanary', () => {
  let eventsDir: string

  afterEach(() => {
    delete process.env.CHANAKYA_EVENTS_DIR
    if (eventsDir) {
      try { fs.rmSync(eventsDir, { recursive: true, force: true }) } catch { /* best-effort */ }
    }
  })

  it('does not warn when SQL and JSONL counts match', () => {
    eventsDir = makeTmpEventsDir()
    process.env.CHANAKYA_EVENTS_DIR = eventsDir
    const runId = uuidv4()
    createRun(runId, 'canary-match')

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    insertCompletedDagTask(runId)
    insertCompletedDagTask(runId)
    writeTaskCompleteEvents(runId, eventsDir, 2)

    assertDriftCanary(runId)

    expect(warnSpy).not.toHaveBeenCalled()
    warnSpy.mockRestore()
  })

  it('warns when SQL count > JSONL count (JSONL lost events)', () => {
    eventsDir = makeTmpEventsDir()
    process.env.CHANAKYA_EVENTS_DIR = eventsDir
    const runId = uuidv4()
    createRun(runId, 'canary-sql-ahead')

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    insertCompletedDagTask(runId)
    insertCompletedDagTask(runId)
    insertCompletedDagTask(runId)
    writeTaskCompleteEvents(runId, eventsDir, 1)

    assertDriftCanary(runId)

    // console.warn is called with a single formatted string
    expect(warnSpy).toHaveBeenCalledOnce()
    const msg = warnSpy.mock.calls[0][0] as string
    expect(msg).toContain('[drift-canary]')
    expect(msg).toContain('SQL completed=3')
    expect(msg).toContain('JSONL task_complete=1')

    warnSpy.mockRestore()
  })

  it('warns when JSONL count > SQL count (SQL lost events)', () => {
    eventsDir = makeTmpEventsDir()
    process.env.CHANAKYA_EVENTS_DIR = eventsDir
    const runId = uuidv4()
    createRun(runId, 'canary-jsonl-ahead')

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    insertCompletedDagTask(runId)
    writeTaskCompleteEvents(runId, eventsDir, 3)

    assertDriftCanary(runId)

    expect(warnSpy).toHaveBeenCalledOnce()
    const msg = warnSpy.mock.calls[0][0] as string
    expect(msg).toContain('[drift-canary]')
    expect(msg).toContain('SQL completed=1')
    expect(msg).toContain('JSONL task_complete=3')

    warnSpy.mockRestore()
  })

  it('does not throw or warn when JSONL file is missing (treats missing as 0)', () => {
    eventsDir = makeTmpEventsDir()
    process.env.CHANAKYA_EVENTS_DIR = eventsDir
    const runId = uuidv4()
    createRun(runId, 'canary-no-jsonl')

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    // 0 SQL completed, no JSONL file — 0==0, no mismatch
    assertDriftCanary(runId)

    expect(warnSpy).not.toHaveBeenCalled()
    warnSpy.mockRestore()
  })

  it('F-15: deduplicates by taskId — two task_complete for same taskId counts as 1', () => {
    eventsDir = makeTmpEventsDir()
    process.env.CHANAKYA_EVENTS_DIR = eventsDir
    const runId = uuidv4()
    createRun(runId, 'canary-dedup')

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    // SQL has 1 completed task
    insertCompletedDagTask(runId)

    // JSONL has 2 task_complete events for the same taskId (re-spawn scenario)
    const sharedTaskId = uuidv4()
    writeTaskCompleteEventsForSameId(runId, eventsDir, sharedTaskId, 2)

    assertDriftCanary(runId)

    // Should NOT warn: distinct taskId count = 1, SQL count = 1 → match
    expect(warnSpy).not.toHaveBeenCalled()
    warnSpy.mockRestore()
  })
})

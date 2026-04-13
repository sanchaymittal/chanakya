import { describe, it, expect, afterAll } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import {
  insertDagTask,
  updateDagTaskStatus,
  getDagTaskById,
  getDagTaskByName,
  getDagTasksByRun,
  closeDb,
} from '../../src/memory/sqlite'
import type { TaskNode } from '../../src/types/task'
import fs from 'fs'
import path from 'path'

function makeTask(overrides: Partial<TaskNode> = {}): TaskNode {
  const name = overrides.name ?? `test-task-${uuidv4()}`
  return {
    taskId: uuidv4(),
    name,
    spec: { name, intent: 'do something' },
    dependsOn: [],
    status: 'pending',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  }
}

describe('dag_tasks SQLite', () => {
  const runId = uuidv4()

  afterAll(() => {
    closeDb()
    const dbPath = path.resolve('.chanakya/db/chanakya.db')
    if (fs.existsSync(dbPath)) {
      fs.unlinkSync(dbPath)
    }
  })

  it('insertDagTask + getDagTaskById roundtrip', () => {
    const task = makeTask()
    insertDagTask(task, runId)
    const found = getDagTaskById(task.taskId)
    expect(found).toBeDefined()
    expect(found!.taskId).toBe(task.taskId)
    expect(found!.name).toBe(task.name)
    expect(found!.status).toBe('pending')
  })

  it('getDagTaskByName finds task within run', () => {
    const task = makeTask({ name: `named-${uuidv4()}` })
    insertDagTask(task, runId)
    const found = getDagTaskByName(runId, task.name)
    expect(found).toBeDefined()
    expect(found!.taskId).toBe(task.taskId)
  })

  it('updateDagTaskStatus changes status and stores diff/summary', () => {
    const task = makeTask()
    insertDagTask(task, runId)
    updateDagTaskStatus(task.taskId, 'completed', { diff: '+ added line', summary: 'done' })
    const found = getDagTaskById(task.taskId)
    expect(found!.status).toBe('completed')
    expect(found!.diff).toBe('+ added line')
    expect(found!.summary).toBe('done')
  })

  it('getDagTasksByRun returns all tasks for a run', () => {
    const run2 = uuidv4()
    const t1 = makeTask({ name: 'alpha' })
    const t2 = makeTask({ name: 'beta' })
    insertDagTask(t1, run2)
    insertDagTask(t2, run2)
    const tasks = getDagTasksByRun(run2)
    expect(tasks.length).toBe(2)
    const names = tasks.map(t => t.name)
    expect(names).toContain('alpha')
    expect(names).toContain('beta')
  })

  it('updateDagTaskStatus with failureReason stores reason', () => {
    const task = makeTask()
    insertDagTask(task, runId)
    updateDagTaskStatus(task.taskId, 'failed', { failureReason: 'agent crashed' })
    const found = getDagTaskById(task.taskId)
    expect(found!.status).toBe('failed')
    expect(found!.failureReason).toBe('agent crashed')
  })
})

import { describe, it, expect } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import { TaskGraph, TaskGraphCycleError, TaskGraphDuplicateNameError } from '../../src/runtime/task-graph'
import type { TaskSpec } from '../../src/types/task'

function spec(name: string): TaskSpec {
  return { name, intent: `do ${name}` }
}

describe('TaskGraph', () => {
  it('add() inserts a node as pending', () => {
    const g = new TaskGraph()
    const id = uuidv4()
    g.add(id, spec('alpha'), [])
    expect(g.get(id)?.status).toBe('pending')
  })

  it('get() resolves by name or taskId', () => {
    const g = new TaskGraph()
    const id = uuidv4()
    g.add(id, spec('beta'), [])
    expect(g.get('beta')?.taskId).toBe(id)
    expect(g.get(id)?.name).toBe('beta')
  })

  it('readyTasks() returns nodes with status ready', () => {
    const g = new TaskGraph()
    const id = uuidv4()
    g.add(id, spec('r'), [])
    g.transition(id, 'ready')
    const ready = g.readyTasks()
    expect(ready.length).toBe(1)
    expect(ready[0].taskId).toBe(id)
  })

  it('isDone() is false when graph is empty', () => {
    const g = new TaskGraph()
    expect(g.isDone()).toBe(false)
  })

  it('isDone() is false when any task is not terminal', () => {
    const g = new TaskGraph()
    const id = uuidv4()
    g.add(id, spec('x'), [])
    g.transition(id, 'running')
    expect(g.isDone()).toBe(false)
  })

  it('isDone() is true when all tasks are completed or failed', () => {
    const g = new TaskGraph()
    const a = uuidv4()
    const b = uuidv4()
    g.add(a, spec('a'), [])
    g.add(b, spec('b'), [])
    g.transition(a, 'completed')
    g.transition(b, 'failed')
    expect(g.isDone()).toBe(true)
  })

  it('dependentsOf() returns tasks that depend on the given taskId', () => {
    const g = new TaskGraph()
    const parent = uuidv4()
    const child = uuidv4()
    g.add(parent, spec('parent'), [])
    g.add(child, spec('child'), [parent])
    const deps = g.dependentsOf(parent)
    expect(deps.length).toBe(1)
    expect(deps[0].taskId).toBe(child)
  })

  it('depsCompleted() returns true when all deps are completed', () => {
    const g = new TaskGraph()
    const a = uuidv4()
    const b = uuidv4()
    g.add(a, spec('a'), [])
    g.add(b, spec('b'), [a])
    g.transition(a, 'completed')
    expect(g.depsCompleted(b)).toBe(true)
  })

  it('depsCompleted() returns false when any dep is not completed', () => {
    const g = new TaskGraph()
    const a = uuidv4()
    const b = uuidv4()
    g.add(a, spec('a'), [])
    g.add(b, spec('b'), [a])
    g.transition(a, 'running')
    expect(g.depsCompleted(b)).toBe(false)
  })

  it('throws TaskGraphCycleError on direct self-reference', () => {
    const g = new TaskGraph()
    const id = uuidv4()
    expect(() => g.add(id, spec('selfref'), [id])).toThrow(TaskGraphCycleError)
  })

  it('throws TaskGraphCycleError on transitive cycle via forward reference (A→B, B→A)', () => {
    const g = new TaskGraph()
    const a = uuidv4()
    const b = uuidv4()
    // A declares dep on B (forward ref — B not in graph yet). Fine.
    g.add(a, spec('na'), [b])
    // B declares dep on A — creates A→B→A cycle. Must throw.
    expect(() => g.add(b, spec('nb'), [a])).toThrow(TaskGraphCycleError)
  })

  it('throws TaskGraphDuplicateNameError on duplicate name', () => {
    const g = new TaskGraph()
    g.add(uuidv4(), spec('dup'), [])
    expect(() => g.add(uuidv4(), spec('dup'), [])).toThrow(TaskGraphDuplicateNameError)
  })

  it('allNodes() returns all added nodes', () => {
    const g = new TaskGraph()
    g.add(uuidv4(), spec('p'), [])
    g.add(uuidv4(), spec('q'), [])
    expect(g.allNodes().length).toBe(2)
  })

  it('transition() throws for unknown taskId', () => {
    const g = new TaskGraph()
    expect(() => g.transition('ghost-id', 'ready')).toThrow()
  })
})

# Phase 5 — Multi-Agent DAG Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable chanakya to build chanakya — a root agent can decompose work into subtasks via `register_task`, each subtask runs as an independent AgentNode in its own git sandbox, RunCoordinator manages the DAG reactively via a SQLite-first event bus, and a combined diff is returned when all tasks complete.

**Architecture:** RunBus (Node.js EventEmitter) carries coordination events; every event is written to SQLite before firing so SQLite is always the source of truth. TaskGraph holds the in-memory DAG and is rebuilt from SQLite on restart. RunCoordinator is purely reactive — it subscribes to bus events, spawns AgentNodes on `task:ready`, merges sandboxes on `task:complete`, and resolves when `TaskGraph.isDone()`. ObserverServer exposes a read-only `GET /` endpoint so external tools can inspect a live run.

**Tech Stack:** TypeScript (CommonJS), better-sqlite3, Node.js EventEmitter, Node.js http, vitest, uuid, existing Sandbox/Session/Harness/ChanakayMCPServer from Phase 4.

---

## File Map

**New files:**
```
src/types/task.ts                      — TaskStatus, TaskSpec, TaskNode
src/runtime/run-bus.ts                 — RunBus (EventEmitter + SQLite)
src/runtime/task-graph.ts              — TaskGraph (in-memory DAG, cycle detection)
src/runtime/observer-server.ts         — ObserverServer (read-only HTTP GET /)
src/tools/register-task.ts             — makeRegisterTask factory
src/tools/task-failed.ts               — taskFailed tool fn
src/tools/get-task-status.ts           — makeGetTaskStatus factory
src/tools/get-task-result.ts           — makeGetTaskResult factory
src/tools/get-run-graph.ts             — makeGetRunGraph factory
src/tools/session-read.ts              — sessionRead tool fn
tests/unit/run-bus.test.ts
tests/unit/task-graph.test.ts
tests/unit/coordination-tools.test.ts
tests/unit/observer-server.test.ts
tests/integration/multi-agent-dag.test.ts
```

**Modified files:**
```
src/memory/sqlite.ts         — add dag_tasks table + 5 query functions
src/runtime/session.ts       — add markFailed(), isFailed(), failureReason
src/runtime/sandbox.ts       — expose branch property
src/runtime/harness.ts       — replace intent→ContextPacket, remove timeout
src/runtime/tool-registry.ts — add assembleWithCoordination()
src/tools/index.ts           — export new tool types
src/coordinator/run-coordinator.ts — full rewrite
```

---

## Task 1: TaskStatus, TaskSpec, TaskNode types

**Files:**
- Create: `src/types/task.ts`

- [ ] **Step 1: Write the file**

```typescript
// src/types/task.ts

export type TaskStatus =
  | 'pending'
  | 'ready'
  | 'running'
  | 'blocked'
  | 'completed'
  | 'failed'

export interface TaskSpec {
  name: string          // human-readable, unique within run; used in dependsOn[]
  intent: string        // what the agent should do
  scope?: string[]      // file-path prefixes (convention, not enforced)
  agent?: 'claude-code' | 'gemini' | 'auto'
  model?: string
}

export interface TaskNode {
  taskId: string
  name: string
  spec: TaskSpec
  dependsOn: string[]      // resolved to taskIds at insertion
  status: TaskStatus
  diff?: string
  summary?: string
  failureReason?: string
  createdAt: number
  updatedAt: number
}

export interface ContextPacket {
  runGoal: string
  taskName: string
  taskId: string
  taskIntent: string
}
```

- [ ] **Step 2: Verify TypeScript compiles**

Run: `npx tsc --noEmit`
Expected: no errors

- [ ] **Step 3: Commit**

```bash
git add src/types/task.ts
git commit -m "feat: add TaskStatus, TaskSpec, TaskNode, ContextPacket types"
```

---

## Task 2: SQLite dag_tasks table + query functions

**Files:**
- Modify: `src/memory/sqlite.ts`
- Create: `tests/unit/dag-tasks-sqlite.test.ts`

- [ ] **Step 1: Write the failing tests**

```typescript
// tests/unit/dag-tasks-sqlite.test.ts
import { describe, it, expect, beforeEach, afterAll } from 'vitest'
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

function makeTask(overrides: Partial<TaskNode> = {}): TaskNode {
  return {
    taskId: uuidv4(),
    name: 'test-task',
    spec: { name: 'test-task', intent: 'do something' },
    dependsOn: [],
    status: 'pending',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  }
}

describe('dag_tasks SQLite', () => {
  const runId = uuidv4()

  afterAll(() => closeDb())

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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/unit/dag-tasks-sqlite.test.ts`
Expected: FAIL — `insertDagTask is not a function`

- [ ] **Step 3: Add dag_tasks schema and query functions to sqlite.ts**

In `src/memory/sqlite.ts`, add to `initSchema()`:

```typescript
// Inside initSchema(), after the existing CREATE TABLE statements:
db.exec(`
  CREATE TABLE IF NOT EXISTS dag_tasks (
    task_id        TEXT    PRIMARY KEY,
    run_id         TEXT    NOT NULL,
    name           TEXT    NOT NULL,
    intent         TEXT    NOT NULL,
    scope          TEXT,
    agent          TEXT,
    model          TEXT,
    depends_on     TEXT    NOT NULL DEFAULT '[]',
    status         TEXT    NOT NULL DEFAULT 'pending',
    diff           TEXT,
    summary        TEXT,
    failure_reason TEXT,
    created_at     INTEGER NOT NULL,
    updated_at     INTEGER NOT NULL,
    FOREIGN KEY (run_id) REFERENCES runs(id)
  );
  CREATE INDEX IF NOT EXISTS idx_dag_tasks_run_id ON dag_tasks(run_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_dag_tasks_run_name ON dag_tasks(run_id, name);
`)
```

Add these functions at the bottom of `src/memory/sqlite.ts`:

```typescript
import type { TaskNode, TaskStatus } from '../types/task'

export function insertDagTask(task: TaskNode, runId: string): void {
  getDb()
    .prepare(`
      INSERT INTO dag_tasks
        (task_id, run_id, name, intent, scope, agent, model, depends_on,
         status, diff, summary, failure_reason, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      task.taskId,
      runId,
      task.name,
      task.spec.intent,
      task.spec.scope ? JSON.stringify(task.spec.scope) : null,
      task.spec.agent ?? null,
      task.spec.model ?? null,
      JSON.stringify(task.dependsOn),
      task.status,
      task.diff ?? null,
      task.summary ?? null,
      task.failureReason ?? null,
      task.createdAt,
      task.updatedAt,
    )
}

export function updateDagTaskStatus(
  taskId: string,
  status: TaskStatus,
  extra: { diff?: string; summary?: string; failureReason?: string } = {}
): void {
  getDb()
    .prepare(`
      UPDATE dag_tasks
      SET status = ?, diff = COALESCE(?, diff), summary = COALESCE(?, summary),
          failure_reason = COALESCE(?, failure_reason), updated_at = ?
      WHERE task_id = ?
    `)
    .run(
      status,
      extra.diff ?? null,
      extra.summary ?? null,
      extra.failureReason ?? null,
      Date.now(),
      taskId,
    )
}

function rowToTaskNode(row: Record<string, unknown>): TaskNode {
  return {
    taskId: row.task_id as string,
    name: row.name as string,
    spec: {
      name: row.name as string,
      intent: row.intent as string,
      scope: row.scope ? JSON.parse(row.scope as string) : undefined,
      agent: row.agent as TaskNode['spec']['agent'],
      model: row.model as string | undefined,
    },
    dependsOn: JSON.parse(row.depends_on as string),
    status: row.status as TaskStatus,
    diff: (row.diff as string | null) ?? undefined,
    summary: (row.summary as string | null) ?? undefined,
    failureReason: (row.failure_reason as string | null) ?? undefined,
    createdAt: row.created_at as number,
    updatedAt: row.updated_at as number,
  }
}

export function getDagTaskById(taskId: string): TaskNode | undefined {
  const row = getDb()
    .prepare('SELECT * FROM dag_tasks WHERE task_id = ?')
    .get(taskId) as Record<string, unknown> | undefined
  return row ? rowToTaskNode(row) : undefined
}

export function getDagTaskByName(runId: string, name: string): TaskNode | undefined {
  const row = getDb()
    .prepare('SELECT * FROM dag_tasks WHERE run_id = ? AND name = ?')
    .get(runId, name) as Record<string, unknown> | undefined
  return row ? rowToTaskNode(row) : undefined
}

export function getDagTasksByRun(runId: string): TaskNode[] {
  const rows = getDb()
    .prepare('SELECT * FROM dag_tasks WHERE run_id = ? ORDER BY created_at')
    .all(runId) as Record<string, unknown>[]
  return rows.map(rowToTaskNode)
}
```

- [ ] **Step 4: Run tests — expect PASS**

Run: `npx vitest run tests/unit/dag-tasks-sqlite.test.ts`
Expected: 5 tests PASS

- [ ] **Step 5: Run full test suite to check no regressions**

Run: `npx vitest run`
Expected: all 25 existing tests + 5 new = 30 PASS

- [ ] **Step 6: Commit**

```bash
git add src/memory/sqlite.ts src/types/task.ts tests/unit/dag-tasks-sqlite.test.ts
git commit -m "feat: add dag_tasks SQLite table and query functions"
```

---

## Task 3: Session.markFailed + isFailed + failureReason

**Files:**
- Modify: `src/runtime/session.ts`
- Modify: `tests/unit/session.test.ts`

- [ ] **Step 1: Add failing tests to session.test.ts**

Append to the existing `describe('Session', ...)` block:

```typescript
it('markFailed sets isFailed=true and stores reason', () => {
  const s = new Session('run-fail', 'task-fail')
  s.markFailed('agent crashed')
  expect(s.isComplete()).toBe(true)
  expect(s.isFailed()).toBe(true)
  expect(s.failureReason).toBe('agent crashed')
})

it('markComplete does not set isFailed', () => {
  const s = new Session('run-ok', 'task-ok')
  s.markComplete('all done')
  expect(s.isFailed()).toBe(false)
  expect(s.failureReason).toBe('')
})

it('markFailed appends task_failed event to JSONL', () => {
  const s = new Session('run-fail-evt', 'task-1')
  s.markFailed('boom')
  const evts = s.events()
  const failEvt = evts.find(e => e.type === 'task_failed')
  expect(failEvt).toBeDefined()
  expect((failEvt!.payload as { reason: string }).reason).toBe('boom')
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/unit/session.test.ts`
Expected: FAIL — `s.isFailed is not a function`

- [ ] **Step 3: Add markFailed, isFailed, failureReason to Session**

In `src/runtime/session.ts`, add these fields and methods to the `Session` class:

```typescript
// Add after private _summary = '':
private _failed = false
private _failureReason = ''

// Add after markComplete():
markFailed(reason: string): void {
  this._complete = true
  this._failed = true
  this._failureReason = reason
  this.append('task_failed', { taskId: this.taskId, reason })
}

isFailed(): boolean {
  return this._failed
}

get failureReason(): string {
  return this._failureReason
}
```

- [ ] **Step 4: Run tests — expect PASS**

Run: `npx vitest run tests/unit/session.test.ts`
Expected: all session tests PASS (8 total)

- [ ] **Step 5: Commit**

```bash
git add src/runtime/session.ts tests/unit/session.test.ts
git commit -m "feat: add Session.markFailed, isFailed, failureReason"
```

---

## Task 4: RunBus

**Files:**
- Create: `src/runtime/run-bus.ts`
- Create: `tests/unit/run-bus.test.ts`

- [ ] **Step 1: Write the failing tests**

```typescript
// tests/unit/run-bus.test.ts
import { describe, it, expect, afterAll } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import { RunBus } from '../../src/runtime/run-bus'
import { getDagTasksByRun, closeDb } from '../../src/memory/sqlite'

afterAll(() => closeDb())

describe('RunBus', () => {
  it('emitTask fires listener with taskId', () => {
    const bus = new RunBus(uuidv4())
    const received: string[] = []
    bus.on('task:registered', (taskId: string) => received.push(taskId))
    bus.emitTask('task:registered', 'task-1', {})
    expect(received).toContain('task-1')
  })

  it('emitTask writes to SQLite BEFORE the listener fires', () => {
    const runId = uuidv4()
    const bus = new RunBus(runId)
    let sqliteWrittenBeforeListener = false

    bus.on('task:registered', () => {
      // At the time the listener fires, SQLite should already have the event
      const events = require('../../src/memory/sqlite').getRunEvents(runId)
      sqliteWrittenBeforeListener = events.some(
        (e: { type: string }) => e.type === 'task:registered'
      )
    })

    bus.emitTask('task:registered', 'task-x', { name: 'foo' })
    expect(sqliteWrittenBeforeListener).toBe(true)
  })

  it('emitTask payload is included in SQLite event', () => {
    const runId = uuidv4()
    const bus = new RunBus(runId)
    bus.emitTask('task:complete', 'task-2', { summary: 'done' })
    const events = require('../../src/memory/sqlite').getRunEvents(runId)
    const evt = events.find((e: { type: string }) => e.type === 'task:complete')
    expect(evt).toBeDefined()
    const payload = JSON.parse(evt.payload)
    expect(payload.taskId).toBe('task-2')
    expect(payload.summary).toBe('done')
  })

  it('multiple listeners all fire', () => {
    const bus = new RunBus(uuidv4())
    let count = 0
    bus.on('task:ready', () => count++)
    bus.on('task:ready', () => count++)
    bus.emitTask('task:ready', 'task-3', {})
    expect(count).toBe(2)
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/unit/run-bus.test.ts`
Expected: FAIL — `RunBus is not a constructor`

- [ ] **Step 3: Implement RunBus**

```typescript
// src/runtime/run-bus.ts
import { EventEmitter } from 'events'
import { appendEvent } from '../memory/sqlite'

export type BusEvent =
  | 'task:registered'
  | 'task:ready'
  | 'task:running'
  | 'task:complete'
  | 'task:failed'

export class RunBus extends EventEmitter {
  constructor(readonly runId: string) {
    super()
  }

  // Write to SQLite FIRST, then emit on EventEmitter. Order is guaranteed.
  emitTask(event: BusEvent, taskId: string, payload: Record<string, unknown> = {}): void {
    appendEvent(this.runId, event, { taskId, ...payload })
    this.emit(event, taskId, payload)
  }
}
```

- [ ] **Step 4: Run tests — expect PASS**

Run: `npx vitest run tests/unit/run-bus.test.ts`
Expected: 4 tests PASS

- [ ] **Step 5: Commit**

```bash
git add src/runtime/run-bus.ts tests/unit/run-bus.test.ts
git commit -m "feat: add RunBus (EventEmitter + SQLite-first event persistence)"
```

---

## Task 5: TaskGraph

**Files:**
- Create: `src/runtime/task-graph.ts`
- Create: `tests/unit/task-graph.test.ts`

- [ ] **Step 1: Write the failing tests**

```typescript
// tests/unit/task-graph.test.ts
import { describe, it, expect } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import { TaskGraph, TaskGraphCycleError, TaskGraphDuplicateNameError } from '../../src/runtime/task-graph'
import type { TaskSpec } from '../../src/types/task'

function spec(name: string): TaskSpec {
  return { name, intent: `do ${name}` }
}

describe('TaskGraph', () => {
  it('add and get by taskId', () => {
    const g = new TaskGraph()
    const id = uuidv4()
    g.add(id, spec('alpha'), [])
    expect(g.get(id)?.name).toBe('alpha')
  })

  it('get by name', () => {
    const g = new TaskGraph()
    const id = uuidv4()
    g.add(id, spec('beta'), [])
    expect(g.get('beta')?.taskId).toBe(id)
  })

  it('add sets status to pending', () => {
    const g = new TaskGraph()
    const id = uuidv4()
    g.add(id, spec('gamma'), [])
    expect(g.get(id)?.status).toBe('pending')
  })

  it('transition changes status', () => {
    const g = new TaskGraph()
    const id = uuidv4()
    g.add(id, spec('delta'), [])
    g.transition(id, 'ready')
    expect(g.get(id)?.status).toBe('ready')
  })

  it('readyTasks returns only ready nodes', () => {
    const g = new TaskGraph()
    const a = uuidv4(); g.add(a, spec('a'), []); g.transition(a, 'ready')
    const b = uuidv4(); g.add(b, spec('b'), []); g.transition(b, 'blocked')
    const c = uuidv4(); g.add(c, spec('c'), []); g.transition(c, 'ready')
    const ready = g.readyTasks().map(n => n.taskId)
    expect(ready).toContain(a)
    expect(ready).toContain(c)
    expect(ready).not.toContain(b)
  })

  it('isDone is false when any task is not terminal', () => {
    const g = new TaskGraph()
    const a = uuidv4(); g.add(a, spec('a'), []); g.transition(a, 'completed')
    const b = uuidv4(); g.add(b, spec('b'), []); g.transition(b, 'running')
    expect(g.isDone()).toBe(false)
  })

  it('isDone is true when all tasks are completed or failed', () => {
    const g = new TaskGraph()
    const a = uuidv4(); g.add(a, spec('a'), []); g.transition(a, 'completed')
    const b = uuidv4(); g.add(b, spec('b'), []); g.transition(b, 'failed')
    expect(g.isDone()).toBe(true)
  })

  it('isDone is false when graph is empty', () => {
    const g = new TaskGraph()
    expect(g.isDone()).toBe(false)
  })

  it('throws TaskGraphDuplicateNameError on duplicate name', () => {
    const g = new TaskGraph()
    g.add(uuidv4(), spec('dup'), [])
    expect(() => g.add(uuidv4(), spec('dup'), [])).toThrow(TaskGraphDuplicateNameError)
  })

  it('depsCompleted returns true when all deps are completed', () => {
    const g = new TaskGraph()
    const depId = uuidv4(); g.add(depId, spec('dep'), []); g.transition(depId, 'completed')
    const childId = uuidv4(); g.add(childId, spec('child'), [depId])
    expect(g.depsCompleted(childId)).toBe(true)
  })

  it('depsCompleted returns false when a dep is not yet completed', () => {
    const g = new TaskGraph()
    const depId = uuidv4(); g.add(depId, spec('dep'), []); g.transition(depId, 'running')
    const childId = uuidv4(); g.add(childId, spec('child'), [depId])
    expect(g.depsCompleted(childId)).toBe(false)
  })

  it('dependentsOf returns tasks that list given taskId in dependsOn', () => {
    const g = new TaskGraph()
    const a = uuidv4(); g.add(a, spec('a'), [])
    const b = uuidv4(); g.add(b, spec('b'), [a])
    const c = uuidv4(); g.add(c, spec('c'), [a])
    const deps = g.dependentsOf(a).map(n => n.taskId)
    expect(deps).toContain(b)
    expect(deps).toContain(c)
  })

  it('allNodes returns all added nodes', () => {
    const g = new TaskGraph()
    const ids = [uuidv4(), uuidv4(), uuidv4()]
    ids.forEach((id, i) => g.add(id, spec(`task-${i}`), []))
    expect(g.allNodes().length).toBe(3)
  })

  it('throws TaskGraphCycleError when adding would create a cycle', () => {
    const g = new TaskGraph()
    const a = uuidv4(); g.add(a, spec('a'), [])
    const b = uuidv4(); g.add(b, spec('b'), [a])
    // Now try to add 'a' again with b as dep — but 'a' already exists, so
    // this tests adding a NEW node whose dep transitively reaches it.
    // Since 'a' already exists, we can't add it again (duplicate name error).
    // Real cycle: add c depending on b, then d depending on c, then try to
    // make a depend on d. But a already exists. So we simulate by checking
    // that the cycle detection would catch it if a fresh graph had cycles.
    // Use numeric IDs to force a scenario:
    const g2 = new TaskGraph()
    const x = 'id-x'; g2.add(x, spec('x'), [])
    const y = 'id-y'; g2.add(y, spec('y'), [x])
    // Now try to add x again with y as dep → duplicate name
    expect(() => g2.add('id-z', spec('x'), [y])).toThrow(TaskGraphDuplicateNameError)
    // Real cycle via IDs: add node that depends on itself
    const g3 = new TaskGraph()
    const self = uuidv4()
    // Can't depend on self before adding — but cycle detection fires:
    expect(() => g3.add(self, spec('self'), [self])).toThrow(TaskGraphCycleError)
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/unit/task-graph.test.ts`
Expected: FAIL — `TaskGraph is not a constructor`

- [ ] **Step 3: Implement TaskGraph**

```typescript
// src/runtime/task-graph.ts
import type { TaskSpec, TaskNode, TaskStatus } from '../types/task'

export class TaskGraphCycleError extends Error {
  constructor(msg: string) { super(msg) }
}
export class TaskGraphDuplicateNameError extends Error {
  constructor(msg: string) { super(msg) }
}

export class TaskGraph {
  private _nodes = new Map<string, TaskNode>()
  private _byName = new Map<string, string>()   // name → taskId

  add(taskId: string, spec: TaskSpec, dependsOn: string[]): void {
    // Duplicate name check
    if (this._byName.has(spec.name)) {
      throw new TaskGraphDuplicateNameError(`duplicate task name: '${spec.name}'`)
    }

    // Cycle detection: does adding (taskId, dependsOn) create a cycle?
    // A cycle exists if taskId is reachable from any dep in the CURRENT graph,
    // OR if taskId appears in its own dependsOn list.
    if (dependsOn.includes(taskId)) {
      throw new TaskGraphCycleError(`cycle detected: task depends on itself`)
    }
    // Since taskId is new, it can't be in existing paths — only self-ref is possible above.
    // But check transitively just in case the graph is pre-seeded with taskId somehow.
    for (const depId of dependsOn) {
      if (this._reachable(depId, taskId, new Set())) {
        throw new TaskGraphCycleError(`cycle detected involving ${taskId}`)
      }
    }

    const node: TaskNode = {
      taskId,
      name: spec.name,
      spec,
      dependsOn,
      status: 'pending',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    this._nodes.set(taskId, node)
    this._byName.set(spec.name, taskId)
  }

  // DFS: can we reach `target` starting from `from`?
  private _reachable(from: string, target: string, visited: Set<string>): boolean {
    if (from === target) return true
    if (visited.has(from)) return false
    visited.add(from)
    const node = this._nodes.get(from)
    if (!node) return false
    return node.dependsOn.some(dep => this._reachable(dep, target, visited))
  }

  transition(taskId: string, to: TaskStatus): void {
    const node = this._nodes.get(taskId)
    if (!node) throw new Error(`TaskGraph: unknown taskId ${taskId}`)
    node.status = to
    node.updatedAt = Date.now()
  }

  readyTasks(): TaskNode[] {
    return Array.from(this._nodes.values()).filter(n => n.status === 'ready')
  }

  isDone(): boolean {
    if (this._nodes.size === 0) return false
    return Array.from(this._nodes.values()).every(
      n => n.status === 'completed' || n.status === 'failed'
    )
  }

  get(nameOrId: string): TaskNode | undefined {
    return this._nodes.get(nameOrId)
      ?? this._nodes.get(this._byName.get(nameOrId) ?? '')
  }

  allNodes(): TaskNode[] {
    return Array.from(this._nodes.values())
  }

  dependentsOf(taskId: string): TaskNode[] {
    return Array.from(this._nodes.values()).filter(
      n => n.dependsOn.includes(taskId)
    )
  }

  depsCompleted(taskId: string): boolean {
    const node = this._nodes.get(taskId)
    if (!node) return false
    return node.dependsOn.every(depId => {
      const dep = this._nodes.get(depId)
      return dep?.status === 'completed'
    })
  }
}
```

- [ ] **Step 4: Run tests — expect PASS**

Run: `npx vitest run tests/unit/task-graph.test.ts`
Expected: 14 tests PASS

- [ ] **Step 5: Run full suite**

Run: `npx vitest run`
Expected: all previous tests + new tests PASS

- [ ] **Step 6: Commit**

```bash
git add src/runtime/task-graph.ts tests/unit/task-graph.test.ts
git commit -m "feat: add TaskGraph with DFS cycle detection and dependency tracking"
```

---

## Task 6: Sandbox.branch property

**Files:**
- Modify: `src/runtime/sandbox.ts`
- Modify: `tests/unit/sandbox.test.ts`

- [ ] **Step 1: Add failing test to sandbox.test.ts**

Append inside the existing `describe` block (or add a new describe block):

```typescript
it('Sandbox.create exposes branch property matching chanakya/<runId>/<taskId>', async () => {
  const runId = 'branchtest-run'
  const taskId = 'branchtest-task'
  let sandbox: Sandbox | null = null
  try {
    sandbox = await Sandbox.create(runId, taskId)
    expect(sandbox.branch).toBe(`chanakya/${runId}/${taskId}`)
  } finally {
    if (sandbox) await sandbox.remove().catch(() => {})
  }
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/unit/sandbox.test.ts`
Expected: FAIL — `sandbox.branch is undefined`

- [ ] **Step 3: Add branch to Sandbox**

In `src/runtime/sandbox.ts`:

```typescript
// Change constructor:
constructor(
  public readonly root: string,
  public readonly branch: string = ''
) {}

// Change Sandbox.create() to pass branch:
static async create(runId: string, taskId: string, baseBranch = 'main'): Promise<Sandbox> {
  const root = path.join(WORKTREES_BASE, `${runId}-${taskId}`)
  const branch = `chanakya/${runId}/${taskId}`
  fs.mkdirSync(WORKTREES_BASE, { recursive: true })
  execSync(`git worktree add "${root}" -b "${branch}" "${baseBranch}"`, { stdio: 'pipe' })
  return new Sandbox(root, branch)
}
```

- [ ] **Step 4: Run tests — expect PASS**

Run: `npx vitest run tests/unit/sandbox.test.ts`
Expected: PASS

- [ ] **Step 5: Run full suite**

Run: `npx vitest run`
Expected: all tests PASS

- [ ] **Step 6: Commit**

```bash
git add src/runtime/sandbox.ts tests/unit/sandbox.test.ts
git commit -m "feat: expose Sandbox.branch property for coordinator merging"
```

---

## Task 7: Harness ContextPacket + remove timeout

**Files:**
- Modify: `src/runtime/harness.ts`

The Harness signature changes: `intent: string` → `contextPacket: ContextPacket`. The timeout is removed. `session.isFailed()` path is added.

- [ ] **Step 1: Rewrite harness.ts**

Replace the entire content of `src/runtime/harness.ts`:

```typescript
import type { CodingAgent } from '../agents/index'
import type { ToolSet } from './tool-set'
import type { Session } from './session'
import type { Sandbox } from './sandbox'
import type { WorkOutput } from '../types/artifacts'
import type { ContextPacket } from '../types/task'
import { ChanakayMCPServer } from './mcp-server'

const POLL_MS = 500

function formatContextPacket(cp: ContextPacket): string {
  return [
    `Run goal: ${cp.runGoal}`,
    `Your task [${cp.taskName}]: ${cp.taskIntent}`,
    `Task ID: ${cp.taskId}`,
    `Call task_complete() when your work is done, or task_failed() if you cannot proceed.`,
  ].join('\n')
}

export class Harness {
  async run(
    agent: CodingAgent,
    toolset: ToolSet,
    session: Session,
    sandbox: Sandbox,
    contextPacket: ContextPacket
  ): Promise<WorkOutput> {
    const mcpServer = new ChanakayMCPServer(toolset, session)
    const { url } = await mcpServer.start()

    const intent = formatContextPacket(contextPacket)
    session.append('agent_started', { agent: agent.name, mcpUrl: url, ts: new Date().toISOString() })

    let proc: import('child_process').ChildProcess
    try {
      proc = await agent.start(session.sessionId, url, intent)
    } catch (err) {
      await mcpServer.stop().catch(() => {})
      throw err
    }

    const errChunks: Buffer[] = []
    proc.stderr?.on('data', (chunk: Buffer) => errChunks.push(chunk))

    const { reason } = await this._waitForSignal(session, proc)

    await mcpServer.stop().catch(() => { /* best-effort */ })
    try { proc.kill('SIGTERM') } catch { /* already gone */ }

    // Agent exited without calling task_complete or task_failed
    if (reason === 'process_exit' && !session.isComplete()) {
      const stderr = Buffer.concat(errChunks).toString('utf8').slice(0, 500)
      return {
        status: 'failure',
        summary: `Agent exited without completing. stderr: ${stderr}`,
        artifacts: [],
      }
    }

    // Agent called task_failed()
    if (session.isFailed()) {
      return {
        status: 'failure',
        summary: session.failureReason,
        artifacts: [],
      }
    }

    // Success path
    const diff = await sandbox.diffSinceBase().catch(() => '')
    session.append('run_complete', { status: 'success', ts: new Date().toISOString() })

    return {
      status: 'success',
      diff,
      summary: session.completionSummary,
      artifacts: [],
    }
  }

  private _waitForSignal(
    session: Session,
    proc: import('child_process').ChildProcess
  ): Promise<{ reason: 'complete' | 'process_exit' }> {
    return new Promise((resolve) => {
      let done = false

      const finish = (reason: 'complete' | 'process_exit') => {
        if (done) return
        done = true
        clearInterval(pollInterval)
        resolve({ reason })
      }

      const pollInterval = setInterval(() => {
        if (session.isComplete()) finish('complete')
      }, POLL_MS)

      proc.on('exit', () => finish('process_exit'))
      proc.on('error', () => finish('process_exit'))
    })
  }
}
```

- [ ] **Step 2: Fix the integration test that uses old Harness signature**

The existing integration test `tests/integration/spawn-gemini.test.ts` test 1 uses `RunCoordinator` (not Harness directly), so it won't break. But check for any direct Harness usage:

Run: `grep -r "harness.run\|new Harness" tests/ src/`
Expected: only `src/coordinator/run-coordinator.ts` calls harness.run — we'll update RunCoordinator in Task 13.

- [ ] **Step 3: Verify TypeScript compiles**

Run: `npx tsc --noEmit`
Expected: no errors (RunCoordinator will have type errors until Task 13, but that's OK for now — we'll fix in Task 13)

- [ ] **Step 4: Commit**

```bash
git add src/runtime/harness.ts
git commit -m "feat: replace Harness intent param with ContextPacket, remove timeout"
```

---

## Task 8: register_task tool

**Files:**
- Create: `src/tools/register-task.ts`
- Create: `tests/unit/coordination-tools.test.ts` (start the file)

- [ ] **Step 1: Write the failing tests**

```typescript
// tests/unit/coordination-tools.test.ts
import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import { TaskGraph } from '../../src/runtime/task-graph'
import { RunBus } from '../../src/runtime/run-bus'
import { makeRegisterTask } from '../../src/tools/register-task'
import { getDagTaskById, getDagTaskByName, closeDb } from '../../src/memory/sqlite'

afterAll(() => closeDb())

describe('register_task tool', () => {
  let graph: TaskGraph
  let bus: RunBus
  let runId: string
  let registerTask: (input: unknown, ctx: unknown) => Promise<string>

  beforeEach(() => {
    runId = uuidv4()
    graph = new TaskGraph()
    bus = new RunBus(runId)
    registerTask = makeRegisterTask(bus, graph, runId)
  })

  it('returns taskId and name on success', async () => {
    const result = await registerTask(
      { spec: { name: 'impl', intent: 'do impl' }, dependsOn: [] },
      {}
    )
    const parsed = JSON.parse(result)
    expect(parsed.taskId).toBeDefined()
    expect(parsed.name).toBe('impl')
  })

  it('inserts task into SQLite as pending initially', async () => {
    const result = JSON.parse(
      await registerTask({ spec: { name: 'db-check', intent: 'check db' }, dependsOn: [] }, {})
    )
    const row = getDagTaskById(result.taskId)
    expect(row).toBeDefined()
  })

  it('task with no deps transitions to ready', async () => {
    const result = JSON.parse(
      await registerTask({ spec: { name: 'no-deps', intent: 'x' }, dependsOn: [] }, {})
    )
    const node = graph.get(result.taskId)
    expect(node?.status).toBe('ready')
  })

  it('task with unmet deps transitions to blocked', async () => {
    // First register 'dep' task
    const depResult = JSON.parse(
      await registerTask({ spec: { name: 'dep', intent: 'dep work' }, dependsOn: [] }, {})
    )
    // dep is ready, not completed — so child should be blocked
    const childResult = JSON.parse(
      await registerTask({ spec: { name: 'child', intent: 'child work' }, dependsOn: ['dep'] }, {})
    )
    const childNode = graph.get(childResult.taskId)
    expect(childNode?.status).toBe('blocked')
  })

  it('returns error for unknown dependsOn name', async () => {
    const result = JSON.parse(
      await registerTask({ spec: { name: 'orphan', intent: 'x' }, dependsOn: ['nonexistent'] }, {})
    )
    expect(result.error).toContain('unknown task name')
  })

  it('returns error for duplicate name', async () => {
    await registerTask({ spec: { name: 'once', intent: 'x' }, dependsOn: [] }, {})
    const result = JSON.parse(
      await registerTask({ spec: { name: 'once', intent: 'y' }, dependsOn: [] }, {})
    )
    expect(result.error).toContain('duplicate task name')
  })

  it('returns error when spec is missing name', async () => {
    const result = JSON.parse(
      await registerTask({ spec: { intent: 'x' }, dependsOn: [] }, {})
    )
    expect(result.error).toBeDefined()
  })

  it('emits task:registered on bus', async () => {
    const events: string[] = []
    bus.on('task:registered', (taskId: string) => events.push(taskId))
    const result = JSON.parse(
      await registerTask({ spec: { name: 'bus-test', intent: 'x' }, dependsOn: [] }, {})
    )
    expect(events).toContain(result.taskId)
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/unit/coordination-tools.test.ts`
Expected: FAIL — `makeRegisterTask is not a function`

- [ ] **Step 3: Implement register_task**

```typescript
// src/tools/register-task.ts
import { v4 as uuidv4 } from 'uuid'
import type { ToolFn } from './index'
import type { RunBus } from '../runtime/run-bus'
import type { TaskGraph } from '../runtime/task-graph'
import type { TaskSpec } from '../types/task'
import { insertDagTask, updateDagTaskStatus } from '../memory/sqlite'

export function makeRegisterTask(
  bus: RunBus,
  graph: TaskGraph,
  runId: string
): ToolFn {
  return async (input, _ctx) => {
    const { spec, dependsOn = [] } = input as { spec: Partial<TaskSpec>; dependsOn: string[] }

    if (!spec?.name || !spec?.intent) {
      return JSON.stringify({ error: 'spec.name and spec.intent are required' })
    }

    const fullSpec: TaskSpec = {
      name: spec.name,
      intent: spec.intent,
      scope: spec.scope,
      agent: spec.agent,
      model: spec.model,
    }

    // Resolve dependsOn names to taskIds
    const resolvedDeps: string[] = []
    for (const nameOrId of dependsOn) {
      const node = graph.get(nameOrId)
      if (!node) {
        return JSON.stringify({ error: `unknown task name: '${nameOrId}'` })
      }
      resolvedDeps.push(node.taskId)
    }

    const taskId = uuidv4()
    const now = Date.now()

    try {
      graph.add(taskId, fullSpec, resolvedDeps)
    } catch (err: unknown) {
      return JSON.stringify({ error: (err as Error).message })
    }

    // SQLite insert as pending
    insertDagTask(graph.get(taskId)!, runId)

    // Evaluate initial status: ready if no unmet deps, blocked otherwise
    const allDepsComplete = resolvedDeps.every(depId => {
      const dep = graph.get(depId)
      return dep?.status === 'completed'
    })
    const initialStatus = resolvedDeps.length === 0 || allDepsComplete ? 'ready' : 'blocked'

    graph.transition(taskId, initialStatus)
    updateDagTaskStatus(taskId, initialStatus)

    bus.emitTask('task:registered', taskId, { name: fullSpec.name, status: initialStatus })

    return JSON.stringify({ taskId, name: fullSpec.name })
  }
}
```

- [ ] **Step 4: Run tests — expect PASS**

Run: `npx vitest run tests/unit/coordination-tools.test.ts`
Expected: 8 tests PASS

- [ ] **Step 5: Commit**

```bash
git add src/tools/register-task.ts tests/unit/coordination-tools.test.ts
git commit -m "feat: add register_task tool with dep resolution and SQLite-first bus emit"
```

---

## Task 9: task_failed tool

**Files:**
- Create: `src/tools/task-failed.ts`
- Modify: `tests/unit/coordination-tools.test.ts`

- [ ] **Step 1: Add failing tests to coordination-tools.test.ts**

Add a new `describe` block at the bottom of `tests/unit/coordination-tools.test.ts`:

```typescript
import { taskFailed } from '../../src/tools/task-failed'
import { Session } from '../../src/runtime/session'

describe('task_failed tool', () => {
  it('calls session.markFailed with the given reason', async () => {
    const session = new Session(uuidv4(), uuidv4())
    const ctx = { sandboxRoot: '/tmp', session }
    await taskFailed({ reason: 'I give up' }, ctx)
    expect(session.isFailed()).toBe(true)
    expect(session.failureReason).toBe('I give up')
    expect(session.isComplete()).toBe(true)
  })

  it('returns ok', async () => {
    const session = new Session(uuidv4(), uuidv4())
    const result = await taskFailed({ reason: 'oops' }, { sandboxRoot: '/tmp', session })
    expect(JSON.parse(result).ok).toBe(true)
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/unit/coordination-tools.test.ts`
Expected: FAIL on the new describe block — `taskFailed is not a function`

- [ ] **Step 3: Implement task_failed**

```typescript
// src/tools/task-failed.ts
import type { ToolFn } from './index'

export const taskFailed: ToolFn = async (input, ctx) => {
  const { reason } = input as { reason: string }
  ctx.session.markFailed(reason)
  return JSON.stringify({ ok: true })
}
```

- [ ] **Step 4: Run tests — expect PASS**

Run: `npx vitest run tests/unit/coordination-tools.test.ts`
Expected: all 10 tests PASS

- [ ] **Step 5: Commit**

```bash
git add src/tools/task-failed.ts tests/unit/coordination-tools.test.ts
git commit -m "feat: add task_failed tool"
```

---

## Task 10: Query tools (get_task_status, get_task_result, get_run_graph, session_read)

**Files:**
- Create: `src/tools/get-task-status.ts`
- Create: `src/tools/get-task-result.ts`
- Create: `src/tools/get-run-graph.ts`
- Create: `src/tools/session-read.ts`
- Modify: `tests/unit/coordination-tools.test.ts`

- [ ] **Step 1: Add failing tests**

Add to `tests/unit/coordination-tools.test.ts`:

```typescript
import { makeGetTaskStatus } from '../../src/tools/get-task-status'
import { makeGetTaskResult } from '../../src/tools/get-task-result'
import { makeGetRunGraph } from '../../src/tools/get-run-graph'
import { sessionRead } from '../../src/tools/session-read'

describe('get_task_status', () => {
  it('returns status for a known task by name', async () => {
    const runId2 = uuidv4()
    const bus2 = new RunBus(runId2)
    const graph2 = new TaskGraph()
    const reg = makeRegisterTask(bus2, graph2, runId2)
    const { taskId } = JSON.parse(await reg({ spec: { name: 'status-test', intent: 'x' }, dependsOn: [] }, {}))

    const getStatus = makeGetTaskStatus(runId2)
    const result = JSON.parse(await getStatus({ nameOrId: 'status-test' }, {}))
    expect(result.name).toBe('status-test')
    expect(result.status).toBe('ready')
    expect(result.taskId).toBe(taskId)
  })

  it('returns error for unknown task', async () => {
    const getStatus = makeGetTaskStatus(uuidv4())
    const result = JSON.parse(await getStatus({ nameOrId: 'ghost' }, {}))
    expect(result.error).toBeDefined()
  })
})

describe('get_task_result', () => {
  it('returns error when task not yet completed', async () => {
    const runId3 = uuidv4()
    const bus3 = new RunBus(runId3)
    const graph3 = new TaskGraph()
    const reg = makeRegisterTask(bus3, graph3, runId3)
    await reg({ spec: { name: 'result-test', intent: 'x' }, dependsOn: [] }, {})

    const getResult = makeGetTaskResult(runId3)
    const result = JSON.parse(await getResult({ nameOrId: 'result-test' }, {}))
    expect(result.error).toContain('not yet completed')
  })

  it('returns diff and summary for completed task', async () => {
    const runId4 = uuidv4()
    const bus4 = new RunBus(runId4)
    const graph4 = new TaskGraph()
    const reg = makeRegisterTask(bus4, graph4, runId4)
    const { taskId } = JSON.parse(await reg({ spec: { name: 'done-task', intent: 'x' }, dependsOn: [] }, {}))

    const { updateDagTaskStatus: upd } = await import('../../src/memory/sqlite')
    upd(taskId, 'completed', { diff: '+ foo', summary: 'done!' })

    const getResult = makeGetTaskResult(runId4)
    const result = JSON.parse(await getResult({ nameOrId: 'done-task' }, {}))
    expect(result.diff).toBe('+ foo')
    expect(result.summary).toBe('done!')
    expect(result.status).toBe('completed')
  })
})

describe('get_run_graph', () => {
  it('returns all tasks for the current run', async () => {
    const runId5 = uuidv4()
    const bus5 = new RunBus(runId5)
    const graph5 = new TaskGraph()
    const reg = makeRegisterTask(bus5, graph5, runId5)
    await reg({ spec: { name: 'graph-a', intent: 'x' }, dependsOn: [] }, {})
    await reg({ spec: { name: 'graph-b', intent: 'y' }, dependsOn: [] }, {})

    const getGraph = makeGetRunGraph(runId5)
    const result = JSON.parse(await getGraph({}, {}))
    expect(result.runId).toBe(runId5)
    expect(result.tasks.length).toBe(2)
    const names = result.tasks.map((t: { name: string }) => t.name)
    expect(names).toContain('graph-a')
    expect(names).toContain('graph-b')
  })
})

describe('session_read', () => {
  it('returns events for a given sessionId', async () => {
    const runId6 = uuidv4()
    const taskId6 = uuidv4()
    const session6 = new Session(runId6, taskId6)
    session6.append('hello', { msg: 'world' })

    const result = JSON.parse(
      await sessionRead({ sessionId: session6.sessionId }, { sandboxRoot: '/tmp', session: session6 })
    )
    expect(result.events.length).toBeGreaterThan(0)
    expect(result.events[0].type).toBe('hello')
  })

  it('returns empty events for unknown sessionId', async () => {
    const session7 = new Session('nope', 'task-1')
    const result = JSON.parse(
      await sessionRead({ sessionId: 'unknown:task' }, { sandboxRoot: '/tmp', session: session7 })
    )
    expect(result.events).toEqual([])
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/unit/coordination-tools.test.ts`
Expected: FAIL on new describe blocks

- [ ] **Step 3: Implement get_task_status.ts**

```typescript
// src/tools/get-task-status.ts
import type { ToolFn } from './index'
import { getDagTaskByName, getDagTasksByRun } from '../memory/sqlite'

export function makeGetTaskStatus(runId: string): ToolFn {
  return async (input, _ctx) => {
    const { nameOrId } = input as { nameOrId: string }
    // Try by name first, then tasks list for ID match
    const byName = getDagTaskByName(runId, nameOrId)
    if (byName) {
      return JSON.stringify({ taskId: byName.taskId, name: byName.name, status: byName.status })
    }
    const all = getDagTasksByRun(runId)
    const byId = all.find(t => t.taskId === nameOrId)
    if (byId) {
      return JSON.stringify({ taskId: byId.taskId, name: byId.name, status: byId.status })
    }
    return JSON.stringify({ error: `task not found: '${nameOrId}'` })
  }
}
```

- [ ] **Step 4: Implement get_task_result.ts**

```typescript
// src/tools/get-task-result.ts
import type { ToolFn } from './index'
import { getDagTaskByName, getDagTasksByRun } from '../memory/sqlite'

export function makeGetTaskResult(runId: string): ToolFn {
  return async (input, _ctx) => {
    const { nameOrId } = input as { nameOrId: string }
    const byName = getDagTaskByName(runId, nameOrId)
    const task = byName ?? getDagTasksByRun(runId).find(t => t.taskId === nameOrId)
    if (!task) return JSON.stringify({ error: `task not found: '${nameOrId}'` })
    if (task.status !== 'completed') {
      return JSON.stringify({ error: `task not yet completed: '${nameOrId}' is '${task.status}'` })
    }
    return JSON.stringify({
      taskId: task.taskId,
      name: task.name,
      status: task.status,
      diff: task.diff ?? '',
      summary: task.summary ?? '',
    })
  }
}
```

- [ ] **Step 5: Implement get_run_graph.ts**

```typescript
// src/tools/get-run-graph.ts
import type { ToolFn } from './index'
import { getDagTasksByRun } from '../memory/sqlite'

export function makeGetRunGraph(runId: string): ToolFn {
  return async (_input, _ctx) => {
    const tasks = getDagTasksByRun(runId)
    return JSON.stringify({
      runId,
      tasks: tasks.map(t => ({
        taskId: t.taskId,
        name: t.name,
        status: t.status,
        dependsOn: t.dependsOn,
        summary: t.summary ?? null,
      })),
    })
  }
}
```

- [ ] **Step 6: Implement session_read.ts**

```typescript
// src/tools/session-read.ts
import fs from 'fs'
import path from 'path'
import type { ToolFn } from './index'
import type { SessionEvent } from '../runtime/session'

const EVENTS_DIR = path.resolve('.chanakya/events')

export const sessionRead: ToolFn = async (input, _ctx) => {
  const { sessionId } = input as { sessionId: string }
  // sessionId format: "<runId>:<taskId>" — JSONL file is per runId
  const runId = sessionId.split(':')[0]
  const file = path.join(EVENTS_DIR, `${runId}.jsonl`)
  if (!fs.existsSync(file)) {
    return JSON.stringify({ events: [] })
  }
  const events: SessionEvent[] = fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(l => JSON.parse(l) as SessionEvent)
  return JSON.stringify({ events })
}
```

- [ ] **Step 7: Run tests — expect PASS**

Run: `npx vitest run tests/unit/coordination-tools.test.ts`
Expected: all 18 tests PASS

- [ ] **Step 8: Commit**

```bash
git add src/tools/get-task-status.ts src/tools/get-task-result.ts \
        src/tools/get-run-graph.ts src/tools/session-read.ts \
        tests/unit/coordination-tools.test.ts
git commit -m "feat: add query tools (get_task_status, get_task_result, get_run_graph, session_read)"
```

---

## Task 11: ToolRegistry.assembleWithCoordination

**Files:**
- Modify: `src/runtime/tool-registry.ts`
- Modify: `src/tools/index.ts`

- [ ] **Step 1: Add failing test to coordination-tools.test.ts**

Append to `tests/unit/coordination-tools.test.ts`:

```typescript
import { ToolRegistry } from '../../src/runtime/tool-registry'
import { Sandbox } from '../../src/runtime/sandbox'
import fs from 'fs'
import os from 'os'

describe('ToolRegistry.assembleWithCoordination', () => {
  it('produces a ToolSet with 12 tools including all coordination tools', () => {
    const runId7 = uuidv4()
    const session7 = new Session(runId7, uuidv4())
    const bus7 = new RunBus(runId7)
    const graph7 = new TaskGraph()
    // Use a temp dir as fake sandbox root (no real git worktree needed for this unit test)
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-tool-'))
    const fakeSandbox = new Sandbox(tmpDir, 'fake/branch')

    const toolset = ToolRegistry.assembleWithCoordination(fakeSandbox, session7, bus7, graph7, runId7)
    const names = toolset.definitions().map(d => d.name)

    const expected = [
      'read_file', 'write_file', 'run_command', 'git_diff', 'graphify_query', 'task_complete',
      'register_task', 'task_failed', 'get_task_status', 'get_task_result', 'get_run_graph', 'session_read',
    ]
    for (const name of expected) {
      expect(names).toContain(name)
    }
    expect(names.length).toBe(12)

    fs.rmSync(tmpDir, { recursive: true, force: true })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/unit/coordination-tools.test.ts`
Expected: FAIL — `ToolRegistry.assembleWithCoordination is not a function`

- [ ] **Step 3: Update src/tools/index.ts to export new tool factories**

Replace `src/tools/index.ts` with:

```typescript
import type { Session } from '../runtime/session'

export interface ToolContext {
  /** Absolute path to the worktree root. All filesystem tools are scoped here. */
  sandboxRoot: string
  /** Live session for appending tool_call / tool_result events */
  session: Session
}

/** Every individual tool implements this signature */
export type ToolFn = (input: unknown, ctx: ToolContext) => Promise<string>

export interface MCPToolDefinition {
  name: string
  description: string
  inputSchema: {
    type: 'object'
    properties: Record<string, { type: string; description: string }>
    required: string[]
  }
}
```

(No change needed — ToolContext stays as-is; coordination tools use factory closures for their extra deps.)

- [ ] **Step 4: Add assembleWithCoordination to tool-registry.ts**

First, add these imports at the top of `src/runtime/tool-registry.ts` (after the existing imports):

```typescript
import { makeRegisterTask } from '../tools/register-task'
import { taskFailed } from '../tools/task-failed'
import { makeGetTaskStatus } from '../tools/get-task-status'
import { makeGetTaskResult } from '../tools/get-task-result'
import { makeGetRunGraph } from '../tools/get-run-graph'
import { sessionRead } from '../tools/session-read'
import type { RunBus } from './run-bus'
import type { TaskGraph } from './task-graph'
```

Then add this static method inside the `ToolRegistry` class, after `assemble()`:

```typescript
static assembleWithCoordination(
  sandbox: Sandbox,
  session: Session,
  bus: RunBus,
  graph: TaskGraph,
  runId: string
): ToolSet {
  const ctx = { sandboxRoot: sandbox.root, session }

  const tools = new Map<string, ToolEntry>([
    // --- Phase 4 tools (inline so we have full Map control) ---
    ['read_file', { fn: readFile, definition: { name: 'read_file', description: 'Read a file inside the sandbox', inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Relative path' } }, required: ['path'] } } }],
    ['write_file', { fn: writeFile, definition: { name: 'write_file', description: 'Write content to a file inside the sandbox', inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Relative path' }, content: { type: 'string', description: 'File content' } }, required: ['path', 'content'] } } }],
    ['run_command', { fn: runCommand, definition: { name: 'run_command', description: 'Run a shell command inside the sandbox', inputSchema: { type: 'object', properties: { cmd: { type: 'string', description: 'Shell command' } }, required: ['cmd'] } } }],
    ['git_diff', { fn: gitDiff, definition: { name: 'git_diff', description: 'Get unified diff of uncommitted changes', inputSchema: { type: 'object', properties: {}, required: [] } } }],
    ['graphify_query', { fn: graphifyQuery, definition: { name: 'graphify_query', description: 'Query the project knowledge graph', inputSchema: { type: 'object', properties: { question: { type: 'string', description: 'Question about the codebase' }, files: { type: 'string', description: 'JSON array of file paths' } }, required: ['question'] } } }],
    ['task_complete', { fn: taskComplete, definition: { name: 'task_complete', description: 'Signal task is complete. MUST be called when done.', inputSchema: { type: 'object', properties: { summary: { type: 'string', description: 'Summary of what was done' } }, required: ['summary'] } } }],
    // --- Phase 5 coordination tools ---
    ['register_task', { fn: makeRegisterTask(bus, graph, runId), definition: { name: 'register_task', description: 'Register a new subtask in the DAG. Returns { taskId, name }.', inputSchema: { type: 'object', properties: { spec: { type: 'object', description: 'TaskSpec: { name, intent, scope?, agent?, model? }' }, dependsOn: { type: 'array', description: 'Task names or IDs this depends on' } }, required: ['spec'] } } }],
    ['task_failed', { fn: taskFailed, definition: { name: 'task_failed', description: 'Signal this task has failed.', inputSchema: { type: 'object', properties: { reason: { type: 'string', description: 'Why the task failed' } }, required: ['reason'] } } }],
    ['get_task_status', { fn: makeGetTaskStatus(runId), definition: { name: 'get_task_status', description: 'Get current status of a task', inputSchema: { type: 'object', properties: { nameOrId: { type: 'string', description: 'Task name or ID' } }, required: ['nameOrId'] } } }],
    ['get_task_result', { fn: makeGetTaskResult(runId), definition: { name: 'get_task_result', description: 'Get diff and summary of a completed task', inputSchema: { type: 'object', properties: { nameOrId: { type: 'string', description: 'Task name or ID' } }, required: ['nameOrId'] } } }],
    ['get_run_graph', { fn: makeGetRunGraph(runId), definition: { name: 'get_run_graph', description: 'Get the full DAG of all tasks in this run', inputSchema: { type: 'object', properties: {}, required: [] } } }],
    ['session_read', { fn: sessionRead, definition: { name: 'session_read', description: "Read another agent's session events", inputSchema: { type: 'object', properties: { sessionId: { type: 'string', description: 'Session ID (runId:taskId)' } }, required: ['sessionId'] } } }],
  ])

  return new ToolSet(tools, ctx)
}
```

- [ ] **Step 5: Run tests — expect PASS**

Run: `npx vitest run tests/unit/coordination-tools.test.ts`
Expected: all 19 tests PASS

- [ ] **Step 6: Run full suite**

Run: `npx vitest run`
Expected: all tests PASS

- [ ] **Step 7: Commit**

```bash
git add src/runtime/tool-registry.ts src/tools/index.ts
git commit -m "feat: add ToolRegistry.assembleWithCoordination (12-tool ToolSet)"
```

---

## Task 12: ObserverServer

**Files:**
- Create: `src/runtime/observer-server.ts`
- Create: `tests/unit/observer-server.test.ts`

- [ ] **Step 1: Write failing tests**

```typescript
// tests/unit/observer-server.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import http from 'http'
import fs from 'fs'
import path from 'path'
import { ObserverServer } from '../../src/runtime/observer-server'
import { TaskGraph } from '../../src/runtime/task-graph'

function httpGet(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let data = ''
      res.on('data', (c: Buffer) => { data += c.toString('utf8') })
      res.on('end', () => resolve(data))
    }).on('error', reject)
  })
}

describe('ObserverServer', () => {
  let server: ObserverServer
  let graph: TaskGraph
  let runId: string

  beforeEach(() => {
    runId = uuidv4()
    graph = new TaskGraph()
  })

  afterEach(async () => {
    if (server) await server.stop().catch(() => {})
  })

  it('starts and returns a URL', async () => {
    server = new ObserverServer(runId, graph, 'executing')
    await server.start()
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  })

  it('GET / returns JSON with runId and tasks array', async () => {
    server = new ObserverServer(runId, graph, 'executing')
    await server.start()
    const body = await httpGet(server.url + '/')
    const data = JSON.parse(body)
    expect(data.runId).toBe(runId)
    expect(Array.isArray(data.tasks)).toBe(true)
  })

  it('GET / reflects current task graph', async () => {
    const taskId = uuidv4()
    graph.add(taskId, { name: 'my-task', intent: 'do something' }, [])
    graph.transition(taskId, 'running')

    server = new ObserverServer(runId, graph, 'executing')
    await server.start()
    const data = JSON.parse(await httpGet(server.url + '/'))
    expect(data.tasks.length).toBe(1)
    expect(data.tasks[0].name).toBe('my-task')
    expect(data.tasks[0].status).toBe('running')
  })

  it('writes observer-url file to .chanakya/runs/<runId>/', async () => {
    server = new ObserverServer(runId, graph, 'executing')
    await server.start()
    const urlFile = path.resolve(`.chanakya/runs/${runId}/observer-url`)
    expect(fs.existsSync(urlFile)).toBe(true)
    expect(fs.readFileSync(urlFile, 'utf8').trim()).toBe(server.url)
  })

  it('stop() closes the server', async () => {
    server = new ObserverServer(runId, graph, 'executing')
    await server.start()
    await server.stop()
    // Second stop should not throw
    await expect(server.stop()).resolves.not.toThrow()
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/unit/observer-server.test.ts`
Expected: FAIL — `ObserverServer is not a constructor`

- [ ] **Step 3: Implement ObserverServer**

```typescript
// src/runtime/observer-server.ts
import http from 'http'
import net from 'net'
import fs from 'fs'
import path from 'path'
import type { TaskGraph } from './task-graph'
import type { RunState } from '../types/state'

export class ObserverServer {
  private _server: http.Server
  private _port = 0
  private _stopped = false

  constructor(
    private readonly runId: string,
    private readonly graph: TaskGraph,
    private readonly runState: RunState
  ) {
    this._server = http.createServer((_req, res) => {
      const tasks = this.graph.allNodes().map(t => ({
        taskId: t.taskId,
        name: t.name,
        status: t.status,
        dependsOn: t.dependsOn,
        summary: t.summary ?? null,
      }))
      const body = JSON.stringify({ runId: this.runId, status: this.runState, tasks })
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      })
      res.end(body)
    })
  }

  get port(): number { return this._port }
  get url(): string { return `http://127.0.0.1:${this._port}` }

  async start(): Promise<void> {
    this._port = await freePort()
    await new Promise<void>((resolve, reject) => {
      this._server.listen(this._port, '127.0.0.1', () => resolve())
      this._server.once('error', reject)
    })
    // Write URL discovery file
    const dir = path.resolve(`.chanakya/runs/${this.runId}`)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'observer-url'), this.url)
  }

  async stop(): Promise<void> {
    if (this._stopped) return
    this._stopped = true
    await new Promise<void>((resolve) => this._server.close(() => resolve()))
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo
      srv.close(() => resolve(port))
    })
    srv.on('error', reject)
  })
}
```

- [ ] **Step 4: Run tests — expect PASS**

Run: `npx vitest run tests/unit/observer-server.test.ts`
Expected: 5 tests PASS

- [ ] **Step 5: Run full suite**

Run: `npx vitest run`
Expected: all tests PASS

- [ ] **Step 6: Commit**

```bash
git add src/runtime/observer-server.ts tests/unit/observer-server.test.ts
git commit -m "feat: add ObserverServer (read-only HTTP GET / for live run inspection)"
```

---

## Task 13: RunCoordinator rewrite

**Files:**
- Modify: `src/coordinator/run-coordinator.ts`

This is a full rewrite. The new RunCoordinator: creates RunBus + TaskGraph + coordinator sandbox + ObserverServer, registers the root task, subscribes to bus events, spawns AgentNodes reactively, merges sandboxes on task:complete, and resolves when all tasks are done.

- [ ] **Step 1: Rewrite run-coordinator.ts**

```typescript
// src/coordinator/run-coordinator.ts
import { v4 as uuidv4 } from 'uuid'
import { execSync, execFileSync } from 'child_process'
import { Sandbox } from '../runtime/sandbox'
import { Session } from '../runtime/session'
import { ToolRegistry } from '../runtime/tool-registry'
import { Harness } from '../runtime/harness'
import { RunBus } from '../runtime/run-bus'
import { TaskGraph } from '../runtime/task-graph'
import { ObserverServer } from '../runtime/observer-server'
import { GeminiAgent } from '../agents/gemini-agent'
import { ClaudeAgent } from '../agents/claude-agent'
import {
  insertDagTask,
  updateDagTaskStatus,
  getDagTasksByRun,
} from '../memory/sqlite'
import type { CodingAgent } from '../agents/index'
import type { WorkOutput } from '../types/artifacts'
import type { TaskNode, ContextPacket } from '../types/task'

export interface RunCoordinatorOptions {
  intent: string
  agent?: 'claude-code' | 'gemini' | 'auto'
  model?: string
  baseBranch?: string
}

export class RunCoordinator {
  private _runId = ''
  private _intent = ''
  private _baseBranch = 'main'
  private _bus!: RunBus
  private _graph!: TaskGraph
  private _coordinatorSandbox!: Sandbox
  private _observer!: ObserverServer
  private _sandboxes = new Map<string, Sandbox>()
  private _resolveFn: (() => void) | null = null
  private _rejectFn: ((err: Error) => void) | null = null

  async execute(opts: RunCoordinatorOptions): Promise<WorkOutput> {
    this._runId = uuidv4()
    this._intent = opts.intent
    this._baseBranch = opts.baseBranch ?? 'main'
    const agentType = opts.agent ?? 'auto'

    this._bus = new RunBus(this._runId)
    this._graph = new TaskGraph()
    this._coordinatorSandbox = await Sandbox.create(this._runId, 'coordinator', this._baseBranch)
    this._observer = new ObserverServer(this._runId, this._graph, 'executing')
    await this._observer.start()

    this._subscribeToBus()

    // Register and immediately ready the root task
    const rootTaskId = uuidv4()
    this._graph.add(rootTaskId, { name: 'root', intent: opts.intent }, [])
    insertDagTask(this._graph.get(rootTaskId)!, this._runId)
    this._graph.transition(rootTaskId, 'ready')
    updateDagTaskStatus(rootTaskId, 'ready')

    return new Promise<WorkOutput>((resolve, reject) => {
      this._resolveFn = async () => {
        await this._observer.stop()
        const diff = await this._coordinatorSandbox.diffSinceBase().catch(() => '')
        await this._coordinatorSandbox.remove().catch(() => {})
        const allTasks = getDagTasksByRun(this._runId)
        const allSuccess = allTasks.every(t => t.status === 'completed')
        resolve({
          status: allSuccess ? 'success' : 'partial',
          diff,
          summary: `Run ${this._runId}: ${allTasks.length} tasks, ${allTasks.filter(t => t.status === 'completed').length} completed`,
          artifacts: [],
        })
      }
      this._rejectFn = async (err: Error) => {
        await this._observer.stop().catch(() => {})
        await this._coordinatorSandbox.remove().catch(() => {})
        reject(err)
      }

      // Spawn root task (fire-and-forget; bus event drives everything else)
      this._spawnTask(this._graph.get(rootTaskId)!, agentType, opts.model)
        .catch(err => this._bus.emitTask('task:failed', rootTaskId, { reason: String(err) }))
    })
  }

  private _subscribeToBus(): void {
    this._bus.on('task:complete', (taskId: string) => {
      this._handleTaskComplete(taskId).catch(err => {
        this._bus.emitTask('task:failed', taskId, { reason: `merge failed: ${err.message}` })
      })
    })

    this._bus.on('task:failed', (taskId: string, payload: Record<string, unknown>) => {
      this._handleTaskFailed(taskId, String(payload.reason ?? 'unknown'))
    })
  }

  private async _spawnTask(task: TaskNode, agentType: string, model?: string): Promise<void> {
    const sandbox = await Sandbox.create(this._runId, task.taskId, this._baseBranch)
    this._sandboxes.set(task.taskId, sandbox)

    const session = new Session(this._runId, task.taskId)
    const toolset = ToolRegistry.assembleWithCoordination(
      sandbox, session, this._bus, this._graph, this._runId
    )

    const contextPacket: ContextPacket = {
      runGoal: this._intent,
      taskName: task.name,
      taskId: task.taskId,
      taskIntent: task.spec.intent,
    }

    const agent = await this._selectAgent(agentType, model)

    this._graph.transition(task.taskId, 'running')
    updateDagTaskStatus(task.taskId, 'running')
    this._bus.emitTask('task:running', task.taskId)

    const harness = new Harness()
    let output: WorkOutput
    try {
      output = await harness.run(agent, toolset, session, sandbox, contextPacket)
    } catch (err) {
      output = { status: 'failure', summary: String(err), artifacts: [] }
    }

    if (output.status === 'success') {
      await sandbox.commitAll(`chanakya: ${task.name} (${task.taskId.slice(0, 8)})`)
      // Store diff/summary on the graph node before emitting complete
      const node = this._graph.get(task.taskId)
      if (node) {
        node.diff = output.diff
        node.summary = output.summary
      }
      this._bus.emitTask('task:complete', task.taskId, {
        diff: output.diff ?? '',
        summary: output.summary,
      })
    } else {
      this._sandboxes.delete(task.taskId)
      await sandbox.remove().catch(() => {})
      this._bus.emitTask('task:failed', task.taskId, { reason: output.summary })
    }
  }

  private async _handleTaskComplete(taskId: string): Promise<void> {
    // Merge task sandbox into coordinator sandbox
    const taskSandbox = this._sandboxes.get(taskId)
    if (taskSandbox) {
      await this._mergeIntoCoordinator(taskSandbox)
      this._sandboxes.delete(taskId)
      await taskSandbox.remove().catch(() => {})
    }

    // Update graph and SQLite
    const task = this._graph.get(taskId)!
    this._graph.transition(taskId, 'completed')
    updateDagTaskStatus(taskId, 'completed', {
      diff: task.diff,
      summary: task.summary,
    })

    // Unblock newly-ready tasks
    for (const t of this._graph.allNodes()) {
      if (t.status === 'blocked' && this._graph.depsCompleted(t.taskId)) {
        this._graph.transition(t.taskId, 'ready')
        updateDagTaskStatus(t.taskId, 'ready')
        this._bus.emitTask('task:ready', t.taskId)
        // Spawn the newly unblocked task
        this._spawnTask(t, 'auto').catch(err =>
          this._bus.emitTask('task:failed', t.taskId, { reason: String(err) })
        )
      }
    }

    // Check if run is done
    if (this._graph.isDone()) {
      this._resolveFn?.()
    }
  }

  private _handleTaskFailed(taskId: string, reason: string): void {
    const task = this._graph.get(taskId)
    if (!task || task.status === 'failed') return

    this._graph.transition(taskId, 'failed')
    updateDagTaskStatus(taskId, 'failed', { failureReason: reason })

    // Cascade failure to all dependents
    for (const dependent of this._graph.dependentsOf(taskId)) {
      if (dependent.status !== 'failed' && dependent.status !== 'completed') {
        this._bus.emitTask('task:failed', dependent.taskId, {
          reason: `dependency '${task.name}' failed: ${reason}`,
        })
      }
    }

    // Check if run is done (all failed)
    if (this._graph.isDone()) {
      this._resolveFn?.()
    }
  }

  private async _mergeIntoCoordinator(taskSandbox: Sandbox): Promise<void> {
    const taskBranch = taskSandbox.branch
    try {
      execSync(`git merge --no-commit --no-ff "${taskBranch}"`, {
        cwd: this._coordinatorSandbox.root,
        stdio: 'pipe',
      })
      execFileSync('git', ['commit', '-m', `merge: ${taskBranch}`, '--allow-empty'], {
        cwd: this._coordinatorSandbox.root,
        stdio: 'pipe',
      })
    } catch (err: unknown) {
      try {
        execSync('git merge --abort', { cwd: this._coordinatorSandbox.root, stdio: 'pipe' })
      } catch { /* best-effort */ }
      const msg = (err as { stderr?: Buffer }).stderr?.toString('utf8') ?? String(err)
      throw new Error(`merge conflict in: ${msg.slice(0, 200)}`)
    }
  }

  private async _selectAgent(type: string, model?: string): Promise<CodingAgent> {
    if (type === 'gemini') {
      const g = new GeminiAgent(model)
      if (await g.available()) return g
    } else if (type === 'claude-code') {
      const c = new ClaudeAgent(model)
      if (await c.available()) return c
    } else {
      const g = new GeminiAgent()
      if (await g.available()) return g
      const c = new ClaudeAgent()
      if (await c.available()) return c
    }
    throw new Error(
      'No coding agent available. Install gemini-cli or claude CLI.'
    )
  }
}
```

- [ ] **Step 2: Verify TypeScript compiles**

Run: `npx tsc --noEmit`
Expected: no errors

- [ ] **Step 3: Run full test suite**

Run: `npx vitest run`
Expected: all tests PASS (the existing spawn-gemini test uses RunCoordinator — Test 1 skips if gemini not installed, Tests 2 and 3 use toolset directly and should still pass)

- [ ] **Step 4: Commit**

```bash
git add src/coordinator/run-coordinator.ts
git commit -m "feat: rewrite RunCoordinator — reactive DAG, RunBus, per-task sandboxes, coordinator merge"
```

---

## Task 14: Integration tests — multi-agent DAG

**Files:**
- Create: `tests/integration/multi-agent-dag.test.ts`

These tests simulate multi-agent coordination by directly driving ToolSets (bypassing subprocess agents), exercising the full coordination stack: TaskGraph state transitions, RunBus events, dependency unblocking, sandbox merging, and cascade failure. This matches what Phase 4 Test 3 does for single-agent flows.

- [ ] **Step 1: Write the integration tests**

```typescript
// tests/integration/multi-agent-dag.test.ts
import { describe, it, expect, afterEach } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import path from 'path'
import { TaskGraph } from '../../src/runtime/task-graph'
import { RunBus } from '../../src/runtime/run-bus'
import { Sandbox } from '../../src/runtime/sandbox'
import { Session } from '../../src/runtime/session'
import { ToolRegistry } from '../../src/runtime/tool-registry'
import {
  insertDagTask,
  updateDagTaskStatus,
  getDagTasksByRun,
  closeDb,
} from '../../src/memory/sqlite'
import { execSync, execFileSync } from 'child_process'

const cleanupSandboxes: Sandbox[] = []

afterEach(async () => {
  while (cleanupSandboxes.length) {
    const s = cleanupSandboxes.pop()!
    await s.remove().catch(() => {})
  }
  closeDb()
})

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function setupRun() {
  const runId = uuidv4()
  const bus = new RunBus(runId)
  const graph = new TaskGraph()

  // Coordinator sandbox for merging
  const coordinatorSandbox = await Sandbox.create(runId, 'coordinator')
  cleanupSandboxes.push(coordinatorSandbox)

  return { runId, bus, graph, coordinatorSandbox }
}

async function mergeIntoCoordinator(taskSandbox: Sandbox, coordinatorSandbox: Sandbox): Promise<void> {
  const taskBranch = taskSandbox.branch
  try {
    execSync(`git merge --no-commit --no-ff "${taskBranch}"`, {
      cwd: coordinatorSandbox.root,
      stdio: 'pipe',
    })
    execFileSync('git', ['commit', '-m', `merge: ${taskBranch}`, '--allow-empty'], {
      cwd: coordinatorSandbox.root,
      stdio: 'pipe',
    })
  } catch {
    try { execSync('git merge --abort', { cwd: coordinatorSandbox.root, stdio: 'pipe' }) } catch { /* */ }
    throw new Error('merge conflict')
  }
}

async function registerTask(
  bus: RunBus,
  graph: TaskGraph,
  runId: string,
  name: string,
  intent: string,
  dependsOn: string[] = []
): Promise<string> {
  const { makeRegisterTask } = await import('../../src/tools/register-task')
  const tool = makeRegisterTask(bus, graph, runId)
  const result = JSON.parse(
    await tool({ spec: { name, intent }, dependsOn }, { sandboxRoot: '/tmp', session: new Session(runId, 'dummy') })
  )
  if (result.error) throw new Error(result.error)
  return result.taskId
}

async function runAgentActions(
  runId: string,
  taskId: string,
  bus: RunBus,
  graph: TaskGraph,
  coordinatorSandbox: Sandbox,
  actions: Array<{ tool: string; input: Record<string, unknown> }>,
  completeSandboxes: Map<string, Sandbox>
): Promise<void> {
  const sandbox = await Sandbox.create(runId, taskId)
  cleanupSandboxes.push(sandbox)
  const session = new Session(runId, taskId)
  const toolset = ToolRegistry.assembleWithCoordination(sandbox, session, bus, graph, runId)

  for (const action of actions) {
    await toolset.execute(action.tool, action.input)
  }

  // Commit and prepare for merge
  await sandbox.commitAll(`test: ${graph.get(taskId)?.name ?? taskId}`)
  completeSandboxes.set(taskId, sandbox)
}

// ─── Test 1: Three-agent DAG with sequential dependency ──────────────────────

describe('Test 1: Three-agent DAG — root registers subtasks, sequential dep', () => {
  it('all 3 tasks complete, combined diff contains files from both subtasks', async () => {
    const { runId, bus, graph, coordinatorSandbox } = await setupRun()
    const completeSandboxes = new Map<string, Sandbox>()
    const completedOrder: string[] = []

    // Set up bus-driven merge + unblock logic (simulating RunCoordinator)
    bus.on('task:complete', async (taskId: string) => {
      completedOrder.push(graph.get(taskId)?.name ?? taskId)
      graph.transition(taskId, 'completed')
      updateDagTaskStatus(taskId, 'completed')

      const sandbox = completeSandboxes.get(taskId)
      if (sandbox) {
        await mergeIntoCoordinator(sandbox, coordinatorSandbox).catch(() => {})
      }

      // Unblock newly ready tasks
      for (const t of graph.allNodes()) {
        if (t.status === 'blocked' && graph.depsCompleted(t.taskId)) {
          graph.transition(t.taskId, 'ready')
          updateDagTaskStatus(t.taskId, 'ready')
          bus.emitTask('task:ready', t.taskId)
        }
      }
    })

    // --- ROOT TASK ---
    const rootId = uuidv4()
    graph.add(rootId, { name: 'root', intent: 'decompose' }, [])
    insertDagTask(graph.get(rootId)!, runId)

    // Register subtasks via tool
    const implId = await registerTask(bus, graph, runId, 'impl', 'implement stub tool', [])
    const testsId = await registerTask(bus, graph, runId, 'tests', 'write tests for stub tool', ['impl'])

    expect(graph.get(implId)?.status).toBe('ready')
    expect(graph.get(testsId)?.status).toBe('blocked')

    // Root completes (no files written)
    await runAgentActions(runId, rootId, bus, graph, coordinatorSandbox, [
      { tool: 'task_complete', input: { summary: 'decomposed into 2 subtasks' } },
    ], completeSandboxes)
    bus.emitTask('task:complete', rootId, { summary: 'decomposed' })

    // Wait for bus to process
    await new Promise(r => setTimeout(r, 50))

    // --- IMPL TASK ---
    expect(graph.get(implId)?.status).toBe('ready')
    await runAgentActions(runId, implId, bus, graph, coordinatorSandbox, [
      { tool: 'write_file', input: { path: 'src/tools/stub-tool.ts', content: 'export const stubTool = "hello from chanakya"' } },
      { tool: 'task_complete', input: { summary: 'implemented stub tool' } },
    ], completeSandboxes)
    bus.emitTask('task:complete', implId, { summary: 'implemented stub tool' })

    await new Promise(r => setTimeout(r, 50))

    // tests task should now be unblocked
    expect(graph.get(testsId)?.status).toBe('ready')

    // --- TESTS TASK ---
    await runAgentActions(runId, testsId, bus, graph, coordinatorSandbox, [
      { tool: 'write_file', input: { path: 'tests/stub-tool.test.ts', content: 'import { stubTool } from "../../src/tools/stub-tool"\n' } },
      { tool: 'task_complete', input: { summary: 'wrote tests' } },
    ], completeSandboxes)
    bus.emitTask('task:complete', testsId, { summary: 'wrote tests' })

    await new Promise(r => setTimeout(r, 50))

    // Assertions
    const allTasks = getDagTasksByRun(runId)
    const rootTask = allTasks.find(t => t.taskId === rootId)
    const implTask = allTasks.find(t => t.taskId === implId)
    const testsTask = allTasks.find(t => t.taskId === testsId)

    expect(implTask?.status).toBe('completed')
    expect(testsTask?.status).toBe('completed')

    // Tests task started only after impl completed
    expect(completedOrder.indexOf('impl')).toBeLessThan(completedOrder.indexOf('tests'))

    // Combined diff contains both files
    const combinedDiff = await coordinatorSandbox.diffSinceBase()
    expect(combinedDiff).toContain('stub-tool.ts')
    expect(combinedDiff).toContain('stub-tool.test.ts')
  }, 30_000)
})

// ─── Test 2: Merge conflict detection ────────────────────────────────────────

describe('Test 2: Merge conflict — two agents write to same file', () => {
  it('second merge fails, task is marked failed', async () => {
    const { runId, bus, graph, coordinatorSandbox } = await setupRun()
    const completeSandboxes = new Map<string, Sandbox>()
    const failedTasks: string[] = []

    bus.on('task:complete', async (taskId: string) => {
      graph.transition(taskId, 'completed')
      const sandbox = completeSandboxes.get(taskId)
      if (sandbox) {
        try {
          await mergeIntoCoordinator(sandbox, coordinatorSandbox)
        } catch {
          failedTasks.push(taskId)
          graph.transition(taskId, 'failed')
          updateDagTaskStatus(taskId, 'failed', { failureReason: 'merge conflict' })
        }
      }
    })

    const aId = await registerTask(bus, graph, runId, 'agent-a', 'write conflict file', [])
    const bId = await registerTask(bus, graph, runId, 'agent-b', 'also write conflict file', [])

    // Agent A writes
    await runAgentActions(runId, aId, bus, graph, coordinatorSandbox, [
      { tool: 'write_file', input: { path: 'src/conflict.ts', content: 'export const x = "from agent A"' } },
      { tool: 'task_complete', input: { summary: 'wrote conflict.ts' } },
    ], completeSandboxes)
    bus.emitTask('task:complete', aId, {})
    await new Promise(r => setTimeout(r, 50))

    // Agent B writes different content to same file
    await runAgentActions(runId, bId, bus, graph, coordinatorSandbox, [
      { tool: 'write_file', input: { path: 'src/conflict.ts', content: 'export const x = "from agent B — different content"' } },
      { tool: 'task_complete', input: { summary: 'wrote conflict.ts' } },
    ], completeSandboxes)
    bus.emitTask('task:complete', bId, {})
    await new Promise(r => setTimeout(r, 50))

    // One should succeed, one should fail due to conflict
    const aFinal = graph.get(aId)?.status
    const bFinal = graph.get(bId)?.status
    const statuses = [aFinal, bFinal]
    expect(statuses).toContain('completed')
    expect(statuses).toContain('failed')
    expect(failedTasks.length).toBeGreaterThan(0)
  }, 30_000)
})

// ─── Test 3: Cascade failure ──────────────────────────────────────────────────

describe('Test 3: Cascade failure — failed dep cascades to dependent', () => {
  it('agent-B is never spawned when agent-A fails', async () => {
    const { runId, bus, graph, coordinatorSandbox } = await setupRun()
    const spawnedTasks: string[] = []

    bus.on('task:ready', (taskId: string) => {
      spawnedTasks.push(taskId)
    })

    bus.on('task:failed', (taskId: string) => {
      graph.transition(taskId, 'failed')
      updateDagTaskStatus(taskId, 'failed', { failureReason: 'cascade' })
      // Cascade to dependents
      for (const dep of graph.dependentsOf(taskId)) {
        if (dep.status !== 'failed' && dep.status !== 'completed') {
          bus.emitTask('task:failed', dep.taskId, { reason: `dependency failed` })
        }
      }
    })

    const aId = await registerTask(bus, graph, runId, 'fail-a', 'this will fail', [])
    const bId = await registerTask(bus, graph, runId, 'fail-b', 'depends on a', ['fail-a'])

    // Agent A explicitly fails
    const aSession = new Session(runId, aId)
    const aSandbox = await Sandbox.create(runId, aId)
    cleanupSandboxes.push(aSandbox)
    const aToolset = ToolRegistry.assembleWithCoordination(aSandbox, aSession, bus, graph, runId)
    await aToolset.execute('task_failed', { reason: 'cannot proceed' })

    bus.emitTask('task:failed', aId, { reason: 'cannot proceed' })
    await new Promise(r => setTimeout(r, 50))

    // B should be failed without ever being spawned (it was blocked, not ready)
    expect(graph.get(bId)?.status).toBe('failed')
    expect(spawnedTasks).not.toContain(bId)
    expect(graph.get(aId)?.status).toBe('failed')
  }, 15_000)
})

// ─── Test 4: Cycle detection ─────────────────────────────────────────────────

describe('Test 4: Cycle detection via register_task tool', () => {
  it('second register_task returns error when dep does not exist yet', async () => {
    const runId = uuidv4()
    const bus = new RunBus(runId)
    const graph = new TaskGraph()
    const { makeRegisterTask } = await import('../../src/tools/register-task')
    const tool = makeRegisterTask(bus, graph, runId)
    const session = new Session(runId, 'dummy')
    const ctx = { sandboxRoot: '/tmp', session }

    // Register task A with no deps
    await tool({ spec: { name: 'cycle-a', intent: 'x' }, dependsOn: [] }, ctx)

    // Try to register task B depending on 'cycle-c' which doesn't exist
    const result = JSON.parse(
      await tool({ spec: { name: 'cycle-b', intent: 'y' }, dependsOn: ['cycle-c'] }, ctx)
    )
    expect(result.error).toContain('unknown task name')

    // Only one task in SQLite (cycle-a)
    const all = getDagTasksByRun(runId)
    expect(all.length).toBe(1)
    expect(all[0].name).toBe('cycle-a')
  })

  it('task with self-dependency returns cycle error', async () => {
    const runId = uuidv4()
    const bus = new RunBus(runId)
    const graph = new TaskGraph()
    const { makeRegisterTask } = await import('../../src/tools/register-task')
    const tool = makeRegisterTask(bus, graph, runId)
    const session = new Session(runId, 'dummy')
    const ctx = { sandboxRoot: '/tmp', session }

    // First register a task so we have a name to reference
    const { taskId: aId } = JSON.parse(
      await tool({ spec: { name: 'self-a', intent: 'x' }, dependsOn: [] }, ctx)
    )

    // Try to register using the taskId as its own dep — cycle
    const result = JSON.parse(
      await tool({ spec: { name: 'self-b', intent: 'y' }, dependsOn: [aId] }, ctx)
    )
    // This should succeed (b depends on a is not a cycle)
    expect(result.error).toBeUndefined()

    // Now the only way to get a real cycle through register_task is to use a
    // not-yet-registered name — which returns "unknown task name"
    const cycleResult = JSON.parse(
      await tool({ spec: { name: 'self-c', intent: 'z' }, dependsOn: ['self-c'] }, ctx)
    )
    expect(cycleResult.error).toBeDefined()
  })
})
```

- [ ] **Step 2: Run the integration tests**

Run: `npx vitest run tests/integration/multi-agent-dag.test.ts`
Expected: 4 tests PASS (Tests 1-4)

- [ ] **Step 3: Run the full test suite**

Run: `npx vitest run`
Expected: all tests PASS (25 original + new unit tests + 4 integration tests)

- [ ] **Step 4: Commit**

```bash
git add tests/integration/multi-agent-dag.test.ts
git commit -m "test: add multi-agent DAG integration tests (3-agent flow, merge conflict, cascade failure, cycle detection)"
```

---

## Final verification

- [ ] **Run complete test suite one last time**

Run: `npx vitest run`
Expected: all tests PASS with 0 failures

- [ ] **Verify TypeScript builds cleanly**

Run: `npx tsc --noEmit`
Expected: no errors

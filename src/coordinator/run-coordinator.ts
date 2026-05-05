// src/coordinator/run-coordinator.ts
import { v4 as uuidv4 } from 'uuid'
import {
  createRun, createThread, updateThreadStatus, getRunThreads,
  insertDagTask, updateDagTaskStatus, getDagTasksByRun, getThreadEvents,
  getThread, appendEvent, getRun
} from '../memory/sqlite'
import { Sandbox } from '../runtime/sandbox'
import { Session } from '../runtime/session'
import { ToolRegistry } from '../runtime/tool-registry'
import { RunBus } from '../runtime/run-bus'
import { TaskGraph } from '../runtime/task-graph'
import { ObserverServer } from '../runtime/observer-server'
import { selectAgent } from '../agents/catalog'
import { dispatchOneTask } from '../core/dispatch-one-task'
import { bumpStateVersion } from '../agents/decision-cache'
import { assertDriftCanary } from '../runtime/drift-canary'
import type { WorkOutput } from '../types/artifacts'
import type { TaskNode, ContextPacket, RunState } from '../types/task'
import type { AgentName } from '../agents/catalog'

export const WATCHDOG_TIMEOUT_MS_DEFAULT = 30 * 60 * 1000

export class RunCoordinator {
  private _watchdogTimeoutMs: number = WATCHDOG_TIMEOUT_MS_DEFAULT

  private _runId: string = ''
  private _runState: RunState = 'idle'
  private _bus: RunBus = new RunBus('')
  private _graph: TaskGraph = new TaskGraph()
  private _sandboxes: Map<string, Sandbox> = new Map()
  private _observerServer?: ObserverServer
  /**
   * Per-task AbortController for cooperative cancel. Created in `_spawnTask` /
   * `spawnTask` and passed as `signal` to `dispatchOneTask`; `cancel()` aborts
   * each target's controller before mutating graph state, which causes the
   * dispatch loop to invoke `adapter.cancel()` and exit promptly.
   */
  private _taskAborters: Map<string, AbortController> = new Map()
  /** When true, _finishRun() does NOT emit run:finished/run:failed — MCP path manages lifecycle explicitly */
  private _headless: boolean = false
  /** Stored baseBranch for headless mode so spawnTask can create sandboxes */
  private _baseBranch: string = 'main'
  /** Per-tool-call timeout (ms). Threaded into every dispatchOneTask call from execute(). */
  private _toolCallTimeoutMs?: number
  /** Per-tool timeout overrides (tool-name → seconds). Threaded into every dispatchOneTask call. */
  private _toolCallTimeoutOverrides?: Record<string, number>

  /**
   * Headless initialization for the MCP path.
   * Sets up bus/graph/observer but does NOT register a root task and does NOT block on run:finished.
   * Call spawnTask() to add tasks incrementally.
   */
  async initialize(options: {
    runId: string
    intent: string
    baseBranch?: string
  }): Promise<void> {
    this._runId = options.runId
    this._baseBranch = options.baseBranch ?? 'main'
    this._runState = 'running'
    this._headless = true
    this._bus = new RunBus(this._runId)
    this._graph = new TaskGraph()

    const coordThreadId = `coordinator:${this._runId}`
    createThread(coordThreadId, this._runId, null, 'coordinator')

    this._observerServer = new ObserverServer(this._runId, () => ({
      status: this._runState,
      tasks: this._graph.allNodes(),
      threads: getRunThreads(this._runId),
    }), this._bus)
    await this._observerServer.start()

    this._subscribeToBus()
  }

  /**
   * Public method for MCP path: register a task in the graph and dispatch it.
   * Returns the full SpawnAgentResult so the MCP server can relay it to the host.
   */
  async spawnTask(args: {
    name: string
    intent: string
    agentType?: AgentName | 'auto'
    model?: string
    parentThreadId?: string
    effort?: import('../types/task').Effort
    intentCategory?: import('../types/task').IntentCategory
    constraints?: import('../types/task').SelectionConstraints
    publishMode?: import('../types/task').PublishMode
  }): Promise<{
    taskId: string
    status: 'success' | 'failure'
    prUrl?: string
    diff: string
    summary: string
    artifacts: string[]
    error?: string
  }> {
    const taskId = uuidv4()
    const agentType: AgentName | 'auto' = args.agentType ?? 'auto'
    const publishMode = args.publishMode ?? 'none'

    const spec: import('../types/task').TaskSpec = {
      name: args.name,
      intent: args.intent,
      agent: agentType,
      model: args.model,
      effort: args.effort,
      intentCategory: args.intentCategory,
      constraints: args.constraints,
      publishMode,
    }
    this._graph.add(taskId, spec, [])
    this._graph.transition(taskId, 'ready')
    insertDagTask(this._graph.get(taskId)!, this._runId)

    createThread(taskId, this._runId, args.parentThreadId ?? null, agentType)
    updateThreadStatus(taskId, 'running')

    this._bus.emitTask('task:registered', taskId, { name: args.name })
    this._bus.emitTask('task:ready', taskId, { name: args.name })

    // Track an AbortController for this task so `cancel()` can abort the
    // dispatch loop and trigger `adapter.cancel()`. Cleared in `finally` so
    // subsequent cancel calls become no-ops on terminal tasks.
    const aborter = new AbortController()
    this._taskAborters.set(taskId, aborter)

    // Dispatch directly and return result, capturing prUrl before emitting bus event
    let result: import('../core/dispatch-one-task').DispatchOneTaskResult
    try {
      result = await dispatchOneTask({
        runId: this._runId,
        taskId,
        name: args.name,
        intent: args.intent,
        agentType,
        baseBranch: this._baseBranch,
        model: args.model,
        effort: args.effort,
        intentCategory: args.intentCategory,
        constraints: args.constraints,
        publishMode,
        keepSandbox: true,
        bus: this._bus,
        graph: this._graph,
        signal: aborter.signal,
      })
    } finally {
      this._taskAborters.delete(taskId)
    }

    const prUrl = result.prUrl

    if (result.status === 'success') {
      const node = this._graph.get(taskId)
      if (node) {
        node.diff = result.diff
        node.summary = result.summary
      }
      if (result._sandbox) {
        this._sandboxes.set(taskId, result._sandbox)
      }
      // Emit task:complete — _handleTaskComplete will update graph/DB but skip _finishRun (headless)
      this._bus.emitTask('task:complete', taskId, {
        diff: result.diff,
        summary: result.summary,
      })
      return {
        taskId,
        status: 'success',
        prUrl,
        diff: result.diff,
        summary: result.summary,
        artifacts: result.artifacts,
      }
    } else {
      this._bus.emitTask('task:failed', taskId, { reason: result.summary ?? 'agent failed' })
      return {
        taskId,
        status: 'failure',
        diff: '',
        summary: result.summary,
        artifacts: [],
        error: result.error ?? result.summary,
      }
    }
  }

  /** Returns all task nodes — used by ChanakayaStdioServer.get_run_status */
  taskGraph(): TaskGraph {
    return this._graph
  }

  /**
   * Cancel an in-flight run or specific task. For each non-terminal target,
   * aborts the task's AbortController (causing `dispatchOneTask` to invoke
   * `adapter.cancel()` and exit the iterator), then marks the node
   * `cancelled` and records `failureReason`. Returns the list of cancelled
   * taskIds.
   *
   * If `taskId` is omitted, cancels every node not in a terminal state
   * (completed | failed | cancelled). Already-terminal tasks are skipped.
   *
   * Race-safe: `_handleTaskComplete` and `_handleTaskFailed` both refuse to
   * overwrite a 'cancelled' status, so a dispatch that finishes during the
   * cancel window cannot re-promote the task. The dispatch loop itself owns
   * the SDK call abort via the signal we passed in `_spawnTask` /
   * `spawnTask`; if the dispatch already returned (terminal), the
   * AbortController is no longer in `_taskAborters` and the abort is a no-op.
   */
  async cancel(args: { runId: string; taskId?: string; reason?: string }): Promise<string[]> {
    const reason = args.reason ?? 'cancelled'
    const targets = args.taskId
      ? [this._graph.get(args.taskId)].filter((n): n is NonNullable<typeof n> => Boolean(n))
      : this._graph.allNodes()
    const cancelled: string[] = []
    const queue = [...targets]
    const seen = new Set<string>()
    while (queue.length > 0) {
      const node = queue.shift()!
      if (seen.has(node.taskId)) continue
      seen.add(node.taskId)
      if (node.status === 'completed' || node.status === 'failed' || node.status === 'cancelled') continue
      // Trigger adapter-level cancel BEFORE mutating graph state. If the
      // dispatch is mid-iteration, this aborts the SDK call / subprocess.
      // If the dispatch already returned, the aborter has been removed and
      // this is a no-op.
      const aborter = this._taskAborters.get(node.taskId)
      if (aborter && !aborter.signal.aborted) {
        aborter.abort()
      }
      this._graph.transition(node.taskId, 'cancelled')
      node.failureReason = reason
      cancelled.push(node.taskId)
      // P42-t2 B3 fix: cascade cancel to dependents — they were waiting on this
      // task, leaving them blocked forever after cancel.
      for (const dep of this._graph.dependentsOf(node.taskId)) {
        queue.push(dep)
      }
    }
    return cancelled
  }

  async execute(options: {
    runId?: string
    intent: string
    baseBranch?: string
    agent?: AgentName | 'auto'
    model?: string
    effort?: import('../types/task').Effort
    intentCategory?: import('../types/task').IntentCategory
    constraints?: import('../types/task').SelectionConstraints
    publishMode?: import('../types/task').PublishMode
    /** Per-tool-call timeout (ms). Threaded to every dispatchOneTask call. */
    toolCallTimeoutMs?: number
    /** Per-tool timeout overrides (tool-name → seconds). Threaded to every dispatchOneTask call. */
    toolCallTimeoutOverrides?: Record<string, number>
  }): Promise<{ runId: string; finalStatus: 'success' | 'partial' | 'failure' }> {
    this._runId = options.runId ?? uuidv4()
    this._runState = 'running'
    this._bus = new RunBus(this._runId)
    this._graph = new TaskGraph()

    if (!options.runId) createRun(this._runId, options.intent)

    const baseBranch = options.baseBranch ?? 'main'
    this._baseBranch = baseBranch
    this._toolCallTimeoutMs = options.toolCallTimeoutMs
    this._toolCallTimeoutOverrides = options.toolCallTimeoutOverrides
    const agentType: AgentName | 'auto' = options.agent ?? 'auto'
    const coordThreadId = `coordinator:${this._runId}`
    createThread(coordThreadId, this._runId, null, 'coordinator')

    this._observerServer = new ObserverServer(this._runId, () => ({
      status: this._runState,
      tasks: this._graph.allNodes(),
      threads: getRunThreads(this._runId),
    }), this._bus)
    await this._observerServer.start()

    this._subscribeToBus()

    // Add initial task
    const rootTaskId = uuidv4()
    const rootSpec: import('../types/task').TaskSpec = {
      name: 'root',
      intent: options.intent,
      agent: agentType,
      effort: options.effort,
      intentCategory: options.intentCategory,
      constraints: options.constraints,
      publishMode: options.publishMode ?? ((options.intentCategory ?? 'coding') === 'coding' ? 'pr' : 'none'),
    }
    this._graph.add(rootTaskId, rootSpec, [])
    this._graph.transition(rootTaskId, 'ready')
    insertDagTask(this._graph.get(rootTaskId)!, this._runId)

    createThread(rootTaskId, this._runId, coordThreadId, agentType)

    this._bus.emitTask('task:registered', rootTaskId, { name: 'root' })
    this._bus.emitTask('task:ready', rootTaskId, { name: 'root' })

    // C4: attach listeners BEFORE await _spawnTask to prevent missed events
    // Watchdog: hard wall-clock cap so a worker that exits without emitting
    // run:finished/run:failed cannot leave the CLI process hung forever.
    const result = this._buildTerminalPromise()

    await this._spawnTask(this._graph.get(rootTaskId)!, agentType, options.model)

    return result
  }

  private _buildTerminalPromise(): Promise<{ runId: string; finalStatus: 'success' | 'partial' | 'failure' }> {
    return new Promise((resolve) => {
      let resolved = false
      const finish = (finalStatus: 'success' | 'partial' | 'failure'): void => {
        if (resolved) return
        resolved = true
        clearTimeout(watchdog)
        resolve({ runId: this._runId, finalStatus })
      }
      this._bus.on('run:finished', (p: { finalStatus: 'success' | 'partial' }) => finish(p.finalStatus))
      this._bus.on('run:failed', () => finish('failure'))
      const watchdog = setTimeout(() => {
        console.error(`[chanakya] run ${this._runId} hit watchdog timeout after ${this._watchdogTimeoutMs}ms — forcing failure`)
        try { this._bus.emit('run:failed', { finalStatus: 'failure', detail: 'watchdog_timeout' }) } catch { /* ignore */ }
        finish('failure')
      }, this._watchdogTimeoutMs)
    })
  }

  async resume(runId: string): Promise<{ runId: string; finalStatus: 'success' | 'partial' | 'failure' }> {
    this._runId = runId
    const run = getRun(runId)
    if (!run) throw new Error(`Run not found: ${runId}`)

    this._runState = 'running'
    this._bus = new RunBus(this._runId)
    this._graph = new TaskGraph()

    // Use the stored base branch from DB (back-compat: defaults to 'main' if column missing)
    const baseBranch = run.base_branch ?? 'main'
    this._baseBranch = baseBranch

    this._observerServer = new ObserverServer(this._runId, () => ({
      status: this._runState,
      tasks: this._graph.allNodes(),
      threads: getRunThreads(this._runId),
    }), this._bus)
    await this._observerServer.start()

    this._subscribeToBus()

    // Rehydrate task graph from DB
    const tasks = getDagTasksByRun(runId)
    for (const task of tasks) {
      this._graph.add(task.taskId, task.spec, task.dependsOn)
      const node = this._graph.get(task.taskId)!
      node.status = task.status
      node.diff = task.diff
      node.summary = task.summary
    }

    // Reset interrupted (running with no completion event) tasks back to ready
    for (const task of tasks) {
      if (task.status === 'running') {
        const events = getThreadEvents(task.taskId)
        const hasComplete = events.some(e => e.type === 'task_complete' || e.type === 'task_failed')
        if (!hasComplete) {
          console.log(`Task ${task.taskId} (${task.name}) was interrupted — resetting to ready.`)
          this._graph.transition(task.taskId, 'ready')
          updateDagTaskStatus(task.taskId, 'ready')
          this._bus.emitTask('task:ready', task.taskId)
        }
      }
    }

    const result = this._buildTerminalPromise()

    // Re-spawn ready tasks
    for (const node of this._graph.allNodes()) {
      if (node.status === 'ready') {
        this._spawnTask(node, node.spec.agent ?? 'auto', node.spec.model).catch(err =>
          this._bus.emitTask('task:failed', node.taskId, { reason: String(err) })
        )
      }
    }

    // If all tasks already done, finish immediately
    if (this._graph.isDone()) {
      this._finishRun()
    }

    return result
  }

  private async _spawnTask(task: TaskNode, agentType: AgentName | 'auto', model?: string): Promise<void> {
    this._graph.transition(task.taskId, 'running')
    updateDagTaskStatus(task.taskId, 'running')
    updateThreadStatus(task.taskId, 'running')
    this._bus.emitTask('task:running', task.taskId)

    const aborter = new AbortController()
    this._taskAborters.set(task.taskId, aborter)

    let result: import('../core/dispatch-one-task').DispatchOneTaskResult
    try {
      result = await dispatchOneTask({
        runId: this._runId,
        taskId: task.taskId,
        name: task.name,
        intent: task.spec.intent,
        agentType,
        baseBranch: this._baseBranch,
        model,
        effort: task.spec.effort,
        intentCategory: task.spec.intentCategory,
        constraints: task.spec.constraints,
        publishMode: task.spec.publishMode ?? 'none',
        keepSandbox: true,
        bus: this._bus,
        graph: this._graph,
        toolCallTimeoutMs: this._toolCallTimeoutMs,
        toolCallTimeoutOverrides: this._toolCallTimeoutOverrides,
        signal: aborter.signal,
      })
    } finally {
      this._taskAborters.delete(task.taskId)
    }

    if (result.status === 'success') {
      const node = this._graph.get(task.taskId)
      if (node) {
        node.diff = result.diff
        node.summary = result.summary
      }
      if (result._sandbox) {
        this._sandboxes.set(task.taskId, result._sandbox)
      }
      this._bus.emitTask('task:complete', task.taskId, {
        diff: result.diff,
        summary: result.summary,
      })
    } else {
      this._bus.emitTask('task:failed', task.taskId, { reason: result.summary ?? 'agent failed' })
    }
  }

  private async _handleTaskComplete(taskId: string): Promise<void> {
    if (this._runState !== 'running') return

    const task = this._graph.get(taskId)!
    // P42-t2 B1 fix: cancel may have arrived while dispatchOneTask was mid-await.
    // Don't overwrite a 'cancelled' status with 'completed'.
    if (task.status === 'cancelled') return
    this._graph.transition(taskId, 'completed')

    // T2: bump state version on success with a non-empty diff (success signal for adaptive scorers)
    if (task.diff && task.diff.length > 0) {
      bumpStateVersion({ intent: task.spec.intent }).catch(() => {})
    }

    const events = getThreadEvents(taskId)
    const taskCompleteEvent = events.find(e => e.type === 'task_complete')
    if (taskCompleteEvent) {
      const payload = JSON.parse(taskCompleteEvent.payload)
      if (payload.summary) {
        task.summary = payload.summary
      }
    }

    updateDagTaskStatus(taskId, 'completed', {
      diff: task.diff,
      summary: task.summary,
    })
    updateThreadStatus(taskId, 'completed')

    const thread = getThread(taskId)
    if (thread?.parent_id) {
      appendEvent(this._runId, 'subtask_complete', {
        taskId,
        name: task.name,
        summary: task.summary,
      }, thread.parent_id)
    }

    const taskSandbox = this._sandboxes.get(taskId)
    if (taskSandbox) {
      this._sandboxes.delete(taskId)
      await taskSandbox.remove().catch(() => {})
    }

    for (const t of this._graph.allNodes()) {
      if (t.status === 'blocked' && this._graph.depsCompleted(t.taskId)) {
        this._graph.transition(t.taskId, 'ready')
        updateDagTaskStatus(t.taskId, 'ready')
        this._bus.emitTask('task:ready', t.taskId)
        this._spawnTask(t, t.spec.agent ?? 'auto', t.spec.model).catch(err =>
          this._bus.emitTask('task:failed', t.taskId, { reason: String(err) })
        )
      }
    }

    if (!this._headless && this._graph.isDone()) {
      this._finishRun()
    }
  }

  private _handleTaskFailed(taskId: string, reason: string): void {
    const task = this._graph.get(taskId)
    if (!task || task.status === 'failed') return
    // P42-t2 B1 fix: don't overwrite 'cancelled' with 'failed' if cancel arrived first.
    if (task.status === 'cancelled') return
    if (this._runState !== 'running') return

    // T2: bump state version so decision-cache key changes for the next select call
    bumpStateVersion({ intent: task.spec.intent }).catch(() => {})

    this._graph.transition(taskId, 'failed')
    updateDagTaskStatus(taskId, 'failed', { failureReason: reason })
    updateThreadStatus(taskId, 'failed')

    const thread = getThread(taskId)
    if (thread?.parent_id) {
      appendEvent(this._runId, 'subtask_failed', {
        taskId,
        name: task?.name ?? taskId,
        reason: reason,
      }, thread.parent_id)
    }

    for (const dependent of this._graph.dependentsOf(taskId)) {
      if (dependent.status !== 'failed' && dependent.status !== 'completed') {
        this._bus.emitTask('task:failed', dependent.taskId, {
          reason: `dependency '${task.name}' failed: ${reason}`,
        })
      }
    }

    if (!this._headless && this._graph.isDone()) {
      this._finishRun()
    }
  }

  private _deriveStatus(): 'success' | 'partial' | 'failure' {
    const nodes = this._graph.allNodes()
    const failed = nodes.filter(n => n.status === 'failed')
    const completed = nodes.filter(n => n.status === 'completed')
    if (failed.length === 0) return 'success'
    if (completed.length === 0) return 'failure'
    return 'partial'
  }

  private async _finishRun(): Promise<void> {
    this._runState = 'completed'
    await this._cleanupAllSandboxes()
    if (this._observerServer) await this._observerServer.stop()
    assertDriftCanary(this._runId)
    const finalStatus = this._deriveStatus()
    if (finalStatus === 'failure') {
      const failedNodes = this._graph.allNodes().filter(n => n.status === 'failed')
      const detail = failedNodes.map(n => n.failureReason ?? n.name).join('; ')
      this._bus.emit('run:failed', { finalStatus: 'failure', detail })
    } else {
      this._bus.emit('run:finished', { finalStatus })
    }
  }

  private async _cleanupAllSandboxes(): Promise<void> {
    const entries = Array.from(this._sandboxes.entries())
    this._sandboxes.clear()
    await Promise.allSettled(entries.map(([, sb]) => sb.remove()))
  }

  private _subscribeToBus(): void {
    this._bus.on('task:complete', (taskId: string) => {
      this._handleTaskComplete(taskId).catch(err => {
        this._bus.emitTask('task:failed', taskId, { reason: `task:complete handler failed: ${err.message}` })
      })
    })

    this._bus.on('task:failed', (taskId: string, payload: Record<string, unknown>) => {
      this._handleTaskFailed(taskId, String(payload.reason ?? 'unknown'))
    })
  }

}

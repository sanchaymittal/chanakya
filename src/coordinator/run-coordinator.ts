// src/coordinator/run-coordinator.ts
import { v4 as uuidv4 } from 'uuid'
import { execFileSync } from 'child_process'
import {
  createRun, createThread, updateThreadStatus, getRunThreads,
  insertDagTask, updateDagTaskStatus, getDagTasksByRun, getThreadEvents,
  getThread, appendEvent
} from '../memory/sqlite'
import { Sandbox } from '../runtime/sandbox'
import { Session } from '../runtime/session'
import { ToolRegistry } from '../runtime/tool-registry'
import { Harness } from '../runtime/harness'
import { RunBus } from '../runtime/run-bus'
import { TaskGraph } from '../runtime/task-graph'
import { ObserverServer } from '../runtime/observer-server'
import { selectAgent } from '../agents/catalog'
import type { WorkOutput } from '../types/artifacts'
import type { TaskNode, ContextPacket, RunState } from '../types/task'
import type { AgentName } from '../agents/catalog'

export interface RunCoordinatorOptions {
  intent: string
  agent?: AgentName | 'auto'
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
  private _resolveOutput: ((out: WorkOutput) => void) | null = null
  private _rejectRun: ((err: Error) => void) | null = null
  private _runState: RunState = 'running'

  async execute(opts: RunCoordinatorOptions): Promise<WorkOutput> {
    this._runId = uuidv4()
    this._intent = opts.intent
    this._baseBranch = opts.baseBranch ?? 'main'
    const agentType = opts.agent ?? 'auto'

    // Create SQLite run record (required by events FK)
    createRun(this._runId, opts.intent)

    this._bus = new RunBus(this._runId)
    this._graph = new TaskGraph()
    this._coordinatorSandbox = await Sandbox.create(this._runId, 'coordinator', this._baseBranch)

    // ObserverServer gets live state via callback (no direct graph reference)
    this._observer = new ObserverServer(this._runId, () => ({
      status: this._runState,
      tasks: this._graph.allNodes(),
      threads: getRunThreads(this._runId),
    }))
    await this._observer.start()

    this._subscribeToBus()

    // Register root task directly (no tool call — coordinator owns root)
    const rootTaskId = uuidv4()
    const rootSpec = { name: 'root', intent: opts.intent }
    createThread(rootTaskId, this._runId, null, 'coordinator')
    this._graph.add(rootTaskId, rootSpec, [])
    insertDagTask(this._graph.get(rootTaskId)!, this._runId)
    this._graph.transition(rootTaskId, 'ready')
    updateDagTaskStatus(rootTaskId, 'ready')

    return new Promise<WorkOutput>((resolve, reject) => {
      this._resolveOutput = resolve
      this._rejectRun = reject

      // Spawn root task immediately (it was just transitioned to ready)
      const rootNode = this._graph.get(rootTaskId)!
      this._spawnTask(rootNode, agentType, opts.model)
        .catch(err => this._bus.emitTask('task:failed', rootTaskId, { reason: String(err) }))
    })
  }

  // Called when graph.isDone() — resolves the execute() Promise.
  // Guards against double-invocation: sets _runState first so subsequent calls
  // from concurrent task:complete / task:failed handlers bail out early.
  private _finishRun(): void {
    if (this._runState !== 'running') return  // already finishing
    this._runState = 'completed'

    // Snapshot what we need synchronously before any async work
    const resolve = this._resolveOutput
    const reject = this._rejectRun
    this._resolveOutput = null
    this._rejectRun = null

    // Cleanup sandboxes, observer, coordinator in background; resolve immediately
    const allTasks = getDagTasksByRun(this._runId)
    const completedCount = allTasks.filter(t => t.status === 'completed').length
    const allSuccess = allTasks.every(t => t.status === 'completed')

    // Best-effort async cleanup (fire-and-forget; errors logged, not thrown)
    Promise.allSettled([
      this._cleanupAllSandboxes(),
      this._observer.stop(),
      this._coordinatorSandbox.diffSinceBase().then(diff => {
        this._coordinatorSandbox.remove().catch(() => {})
        resolve?.({
          status: allSuccess ? 'success' : 'partial',
          diff,
          summary: `Run ${this._runId}: ${allTasks.length} tasks, ${completedCount} completed`,
          artifacts: [],
        })
      }).catch(() => {
        this._coordinatorSandbox.remove().catch(() => {})
        resolve?.({
          status: allSuccess ? 'success' : 'partial',
          diff: '',
          summary: `Run ${this._runId}: ${allTasks.length} tasks, ${completedCount} completed`,
          artifacts: [],
        })
      }),
    ]).catch(err => reject?.(err instanceof Error ? err : new Error(String(err))))
  }

  private async _cleanupAllSandboxes(): Promise<void> {
    const entries = Array.from(this._sandboxes.entries())
    this._sandboxes.clear()
    await Promise.allSettled(entries.map(([, sb]) => sb.remove()))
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

    const thread = getThread(task.taskId)
    const contextPacket: ContextPacket = {
      runGoal: this._intent,
      taskName: task.name,
      taskId: task.taskId,
      taskIntent: task.spec.intent,
      parentThreadId: thread?.parent_id ?? undefined
    }

    const agent = await selectAgent(agentType, model, {
      intent: task.spec.intent,
      effort: 'medium',
      config: {},
      benchProvider: {
        name: 'mock',
        fetchBenches: async () => [],
        listCategories: async () => []
      }
    })

    this._graph.transition(task.taskId, 'running')
    updateDagTaskStatus(task.taskId, 'running')
    updateThreadStatus(task.taskId, 'running')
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
      // Store diff/summary on graph node before emitting complete
      const node = this._graph.get(task.taskId)
      if (node) {
        node.diff = output.diff
        node.summary = output.summary
      }
      this._bus.emitTask('task:complete', task.taskId, {
        diff: output.diff ?? '',
        summary: output.summary ?? '',
      })
    } else {
      this._sandboxes.delete(task.taskId)
      await sandbox.remove().catch(() => {})
      this._bus.emitTask('task:failed', task.taskId, { reason: output.summary ?? 'agent failed' })
    }
  }

  private async _handleTaskComplete(taskId: string): Promise<void> {
    if (this._runState !== 'running') return  // run already finishing

    // Update graph and SQLite
    const task = this._graph.get(taskId)!
    this._graph.transition(taskId, 'completed')

    // Read sub-agent events to fold detailed output back (Phase 23)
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

    // Notify parent thread (Phase 23)
    const thread = getThread(taskId)
    if (thread?.parent_id) {
      appendEvent(this._runId, 'subtask_complete', {
        taskId,
        name: task.name,
        summary: task.summary,
      }, thread.parent_id)
    }

    // Merge task sandbox into coordinator sandbox
    const taskSandbox = this._sandboxes.get(taskId)
    if (taskSandbox) {
      try {
        await this._mergeIntoCoordinator(taskSandbox)
      } finally {
        this._sandboxes.delete(taskId)
        await taskSandbox.remove().catch(() => {})
      }
    }

    // Unblock newly-ready tasks
    for (const t of this._graph.allNodes()) {
      if (t.status === 'blocked' && this._graph.depsCompleted(t.taskId)) {
        this._graph.transition(t.taskId, 'ready')
        updateDagTaskStatus(t.taskId, 'ready')
        this._bus.emitTask('task:ready', t.taskId)
        this._spawnTask(t, 'auto').catch(err =>
          this._bus.emitTask('task:failed', t.taskId, { reason: String(err) })
        )
      }
    }

    // Check if all tasks are done
    if (this._graph.isDone()) {
      this._finishRun()
    }
  }

  private _handleTaskFailed(taskId: string, reason: string): void {
    const task = this._graph.get(taskId)
    if (!task || task.status === 'failed') return
    if (this._runState !== 'running') return  // run already finishing

    this._graph.transition(taskId, 'failed')
    updateDagTaskStatus(taskId, 'failed', { failureReason: reason })
    updateThreadStatus(taskId, 'failed')

    // Notify parent thread (Phase 23)
    const thread = getThread(taskId)
    if (thread?.parent_id) {
      appendEvent(this._runId, 'subtask_failed', {
        taskId,
        name: task?.name ?? taskId,
        reason: reason,
      }, thread.parent_id)
    }

    // Cascade failure to all dependents
    for (const dependent of this._graph.dependentsOf(taskId)) {
      if (dependent.status !== 'failed' && dependent.status !== 'completed') {
        this._bus.emitTask('task:failed', dependent.taskId, {
          reason: `dependency '${task.name}' failed: ${reason}`,
        })
      }
    }

    // Check if all tasks are now terminal
    if (this._graph.isDone()) {
      this._finishRun()
    }
  }

  private _mergeIntoCoordinator(taskSandbox: Sandbox): void {
    const taskBranch = taskSandbox.branch
    try {
      execFileSync('git', ['merge', '--no-commit', '--no-ff', taskBranch], {
        cwd: this._coordinatorSandbox.root,
        stdio: 'pipe',
      })
      execFileSync('git', ['commit', '-m', `merge: ${taskBranch}`, '--allow-empty'], {
        cwd: this._coordinatorSandbox.root,
        stdio: 'pipe',
      })
    } catch (err: unknown) {
      try {
        execFileSync('git', ['merge', '--abort'], {
          cwd: this._coordinatorSandbox.root,
          stdio: 'pipe',
        })
      } catch { /* best-effort */ }
      const msg = (err as { stderr?: Buffer }).stderr?.toString('utf8') ?? String(err)
      throw new Error(`merge conflict in: ${msg.slice(0, 200)}`)
    }
  }

}

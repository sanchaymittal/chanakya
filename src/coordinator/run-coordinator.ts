// src/coordinator/run-coordinator.ts
import { v4 as uuidv4 } from 'uuid'
import { execFileSync } from 'child_process'
import {
  createRun, createThread, updateThreadStatus, getRunThreads,
  insertDagTask, updateDagTaskStatus, getDagTasksByRun, getThreadEvents,
  getThread, appendEvent, getRun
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

export class RunCoordinator {
  private _runId: string = ''
  private _runState: RunState = 'idle'
  private _bus: RunBus = new RunBus('')
  private _graph: TaskGraph = new TaskGraph()
  private _sandboxes: Map<string, Sandbox> = new Map()
  private _coordinatorSandbox!: Sandbox
  private _observerServer?: ObserverServer

  async execute(options: {
    runId?: string
    intent: string
    baseBranch?: string
    agent?: AgentName | 'auto'
    model?: string
  }): Promise<{ runId: string; finalStatus: 'success' | 'partial' | 'failure' }> {
    this._runId = options.runId ?? uuidv4()
    this._runState = 'running'
    this._bus = new RunBus(this._runId)
    this._graph = new TaskGraph()

    if (!options.runId) createRun(this._runId, options.intent)

    const baseBranch = options.baseBranch ?? 'main'
    const agentType: AgentName | 'auto' = options.agent ?? 'auto'
    const coordThreadId = `coordinator:${this._runId}`
    this._coordinatorSandbox = await Sandbox.create(this._runId, 'coordinator', baseBranch)
    createThread(coordThreadId, this._runId, null, 'coordinator')

    this._observerServer = new ObserverServer(this._runId, () => ({
      status: this._runState,
      tasks: this._graph.allNodes(),
      threads: getRunThreads(this._runId),
    }))
    await this._observerServer.start()

    this._subscribeToBus()

    // Add initial task
    const rootTaskId = uuidv4()
    const rootSpec: import('../types/task').TaskSpec = {
      name: 'root',
      intent: options.intent,
      agent: agentType,
    }
    this._graph.add(rootTaskId, rootSpec, [])
    this._graph.transition(rootTaskId, 'ready')
    insertDagTask(this._graph.get(rootTaskId)!, this._runId)

    createThread(rootTaskId, this._runId, coordThreadId, agentType)

    this._bus.emitTask('task:registered', rootTaskId, { name: 'root' })
    this._bus.emitTask('task:ready', rootTaskId, { name: 'root' })

    // C4: attach listeners BEFORE await _spawnTask to prevent missed events
    const result = new Promise<{ runId: string; finalStatus: 'success' | 'partial' | 'failure' }>((resolve, reject) => {
      this._bus.on('run:finished', (p: { finalStatus: 'success' | 'partial' }) => {
        resolve({ runId: this._runId, finalStatus: p.finalStatus })
      })
      this._bus.on('run:failed', (p: { finalStatus: 'failure'; detail?: string }) => {
        resolve({ runId: this._runId, finalStatus: 'failure' })
      })
    })

    await this._spawnTask(this._graph.get(rootTaskId)!, agentType, options.model)

    return result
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
    this._coordinatorSandbox = await Sandbox.create(this._runId, 'coordinator', baseBranch)

    this._observerServer = new ObserverServer(this._runId, () => ({
      status: this._runState,
      tasks: this._graph.allNodes(),
      threads: getRunThreads(this._runId),
    }))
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

    const result = new Promise<{ runId: string; finalStatus: 'success' | 'partial' | 'failure' }>((resolve) => {
      this._bus.on('run:finished', (p: { finalStatus: 'success' | 'partial' }) => {
        resolve({ runId: this._runId, finalStatus: p.finalStatus })
      })
      this._bus.on('run:failed', (p: { finalStatus: 'failure'; detail?: string }) => {
        resolve({ runId: this._runId, finalStatus: 'failure' })
      })
    })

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
    const sandbox = await Sandbox.create(this._runId, task.taskId, this._coordinatorSandbox.branch)
    this._sandboxes.set(task.taskId, sandbox)

    const session = new Session(this._runId, task.taskId)
    const toolset = ToolRegistry.assembleWithCoordination(sandbox, session, this._bus, this._graph, this._runId)

    const thread = getThread(task.taskId)
    const contextPacket: ContextPacket = {
      runGoal: getRun(this._runId)?.intent ?? '',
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
    if (this._runState !== 'running') return

    const task = this._graph.get(taskId)!
    this._graph.transition(taskId, 'completed')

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
      try {
        await this._mergeIntoCoordinator(taskSandbox)
      } finally {
        this._sandboxes.delete(taskId)
        await taskSandbox.remove().catch(() => {})
      }
    }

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

    if (this._graph.isDone()) {
      this._finishRun()
    }
  }

  private _handleTaskFailed(taskId: string, reason: string): void {
    const task = this._graph.get(taskId)
    if (!task || task.status === 'failed') return
    if (this._runState !== 'running') return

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

    if (this._graph.isDone()) {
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
    if (this._coordinatorSandbox) await this._coordinatorSandbox.remove().catch(() => {})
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

  private async _mergeIntoCoordinator(taskSandbox: Sandbox): Promise<void> {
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
    } catch (err) {
      const msg = (err as { stderr?: Buffer }).stderr?.toString('utf8') ?? String(err)
      throw new Error(`merge conflict in: ${msg.slice(0, 200)}`)
    }
  }
}


import { create as createWorktree, remove as removeWorktree } from './worktree'
import { emit } from '../memory/mempalace'
import { appendEvent } from '../memory/sqlite'
import { writeResult, writeTaskStatus } from '../artifacts/store'
import type { CLIAdapter } from '../types/provider'
import type { TaskSpec, ContextPacket, WorkOutput } from '../types/artifacts'

export async function spawn(
  task: TaskSpec,
  context: ContextPacket,
  adapter: CLIAdapter,
  runId: string,
  baseBranch = 'main'
): Promise<WorkOutput> {
  const startedAt = new Date().toISOString()

  emit(runId, 'task:start', { taskId: task.id, adapter: adapter.name, startedAt })
  appendEvent(runId, 'task:start', { taskId: task.id, adapter: adapter.name })
  writeTaskStatus(runId, task.id, { state: 'executing', startedAt })

  let worktreePath: string | null = null

  try {
    worktreePath = createWorktree(runId, task.id, baseBranch)

    const output = await adapter.execute(task, context, worktreePath)

    const completedAt = new Date().toISOString()
    writeResult(runId, task.id, output)
    writeTaskStatus(runId, task.id, { state: output.status === 'success' ? 'completed' : 'failed', startedAt, completedAt })
    emit(runId, 'task:end', { taskId: task.id, status: output.status, completedAt })
    appendEvent(runId, 'task:end', { taskId: task.id, status: output.status })

    return output
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err)
    const output: WorkOutput = {
      status: 'failure',
      summary: `Spawner error: ${errorMsg}`,
      artifacts: [],
    }
    writeResult(runId, task.id, output)
    writeTaskStatus(runId, task.id, { state: 'failed', startedAt, completedAt: new Date().toISOString() })
    emit(runId, 'task:error', { taskId: task.id, error: errorMsg })
    appendEvent(runId, 'task:error', { taskId: task.id, error: errorMsg })
    return output
  } finally {
    if (worktreePath) {
      removeWorktree(worktreePath)
    }
  }
}

import fs from 'fs'
import path from 'path'
import { emit } from '../memory/mempalace'
import { appendEvent } from '../memory/sqlite'

const RUNS_DIR = path.resolve('.chanakya/runs')

interface StatusJson {
  state: string
  startedAt?: string
  completedAt?: string
}

export function pollTaskStatus(
  runId: string,
  taskId: string,
  intervalMs = 2000,
  timeoutMs = 300000
): Promise<StatusJson> {
  const statusPath = path.join(RUNS_DIR, runId, 'tasks', taskId, 'status.json')
  const started = Date.now()
  let lastState = ''

  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer)
        reject(new Error(`Monitor timed out waiting for task ${taskId} after ${timeoutMs}ms`))
        return
      }

      if (!fs.existsSync(statusPath)) return

      try {
        const status = JSON.parse(fs.readFileSync(statusPath, 'utf8')) as StatusJson

        if (status.state !== lastState) {
          lastState = status.state
          emit(runId, 'monitor:state_change', { taskId, state: status.state })
          appendEvent(runId, 'monitor:state_change', { taskId, state: status.state })
        }

        if (status.state === 'completed' || status.state === 'failed') {
          clearInterval(timer)
          resolve(status)
        }
      } catch {
        // status.json may be partially written — retry next tick
      }
    }, intervalMs)
  })
}

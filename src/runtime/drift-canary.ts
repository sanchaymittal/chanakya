import fs from 'fs'
import path from 'path'
import { countCompletedDagTasks } from '../memory/sqlite'

function eventsDir(): string {
  return process.env.CHANAKYA_EVENTS_DIR ?? path.resolve('.chanakya/events')
}

/**
 * Assert that SQL dag_tasks completed count matches JSONL task_complete event count.
 * Logs a warning if they diverge. Never throws — this is a canary, not a hard guard.
 */
export function assertDriftCanary(runId: string): void {
  try {
    const sqlCount = countCompletedDagTasks(runId)

    let jsonlCount = 0
    const file = path.join(eventsDir(), `${runId}.jsonl`)
    if (fs.existsSync(file)) {
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
      for (const line of lines) {
        try {
          const event = JSON.parse(line) as { type: string }
          if (event.type === 'task_complete') jsonlCount++
        } catch {
          // skip malformed lines
        }
      }
    }

    if (sqlCount !== jsonlCount) {
      console.warn(`[drift-canary] run ${runId}: SQL completed=${sqlCount} JSONL task_complete=${jsonlCount} — stores have diverged`)
    }
  } catch (err) {
    // Canary must never break run finalization
    console.warn(`[drift-canary] run ${runId}: canary check failed:`, err)
  }
}

import { parallelBatches } from './dag'
import type { TaskSpec } from '../types/artifacts'

export interface Schedule {
  batches: TaskSpec[][]
  totalTasks: number
  batchCount: number
}

export function schedule(tasks: TaskSpec[]): Schedule {
  const batches = parallelBatches(tasks)
  return {
    batches,
    totalTasks: tasks.length,
    batchCount: batches.length,
  }
}

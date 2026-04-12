import fs from 'fs'
import path from 'path'
import type { TaskSpec, ContextPacket, WorkOutput, ReviewPacket, LearningPacket } from '../types/artifacts'
import type { RunState } from '../types/state'

const RUNS_DIR = path.resolve('.chanakya/runs')

function taskDir(runId: string, taskId: string): string {
  return path.join(RUNS_DIR, runId, 'tasks', taskId)
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true })
}

function writeJson(filePath: string, data: unknown): void {
  ensureDir(path.dirname(filePath))
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8')
}

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T
}

export function writeRunState(runId: string, state: RunState): void {
  writeJson(path.join(RUNS_DIR, runId, 'state.json'), { state, updatedAt: new Date().toISOString() })
}

export function readRunState(runId: string): { state: RunState; updatedAt: string } {
  return readJson(path.join(RUNS_DIR, runId, 'state.json'))
}

export function writeTaskSpec(runId: string, task: TaskSpec): void {
  writeJson(path.join(taskDir(runId, task.id), 'task.json'), task)
}

export function writeContext(runId: string, taskId: string, ctx: ContextPacket): void {
  writeJson(path.join(taskDir(runId, taskId), 'context.json'), ctx)
}

export function writeResult(runId: string, taskId: string, output: WorkOutput): void {
  const dir = taskDir(runId, taskId)
  writeJson(path.join(dir, 'result.json'), output)
  if (output.diff) {
    fs.writeFileSync(path.join(dir, 'result.md'), `# Task Result\n\n${output.summary}\n\n## Diff\n\`\`\`diff\n${output.diff}\n\`\`\``, 'utf8')
  }
}

export function writeReview(runId: string, taskId: string, review: ReviewPacket): void {
  writeJson(path.join(taskDir(runId, taskId), 'review.json'), review)
}

export function writeLearning(runId: string, packet: LearningPacket): void {
  writeJson(path.join(RUNS_DIR, runId, 'learning.json'), packet)
}

export function writeTaskStatus(runId: string, taskId: string, status: { state: string; startedAt?: string; completedAt?: string }): void {
  writeJson(path.join(taskDir(runId, taskId), 'status.json'), status)
}

export function listRuns(): string[] {
  if (!fs.existsSync(RUNS_DIR)) return []
  return fs.readdirSync(RUNS_DIR).filter((f: string) => fs.statSync(path.join(RUNS_DIR, f)).isDirectory())
}

export function listTasks(runId: string): string[] {
  const tasksDir = path.join(RUNS_DIR, runId, 'tasks')
  if (!fs.existsSync(tasksDir)) return []
  return fs.readdirSync(tasksDir).filter((f: string) => fs.statSync(path.join(tasksDir, f)).isDirectory())
}

export function readTaskSpec(runId: string, taskId: string): TaskSpec {
  return readJson(path.join(taskDir(runId, taskId), 'task.json'))
}

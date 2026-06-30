import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { TASK_CLASSES, type TaskClass, type TaskSpec } from './types.js'

const TASK_CLASS_SET = new Set<string>(TASK_CLASSES)

function fail(path: string, field: string, message: string): never {
  throw new Error(`${path}: invalid ${field}: ${message}`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function requireString(data: Record<string, unknown>, path: string, field: string): string {
  const value = data[field]
  if (typeof value !== 'string' || value.length === 0) {
    fail(path, field, 'expected non-empty string')
  }
  return value
}

function requireTimeout(data: Record<string, unknown>, path: string): number {
  const value = data.timeoutMs
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    fail(path, 'timeoutMs', 'expected positive number')
  }
  return value
}

export function loadTask(taskDir: string): TaskSpec {
  const dir = resolve(taskDir)
  const taskJsonPath = join(dir, 'task.json')
  const verifyPath = join(dir, 'verify.sh')

  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(taskJsonPath, 'utf8'))
  } catch (err) {
    throw new Error(`${taskJsonPath}: failed to read task.json: ${(err as Error).message}`)
  }

  if (!isRecord(parsed)) {
    fail(taskJsonPath, 'task.json', 'expected JSON object')
  }

  const id = requireString(parsed, taskJsonPath, 'id')
  const taskClass = requireString(parsed, taskJsonPath, 'class')
  if (!TASK_CLASS_SET.has(taskClass)) {
    fail(taskJsonPath, 'class', `expected one of ${TASK_CLASSES.join(', ')}`)
  }

  const intentTemplate = requireString(parsed, taskJsonPath, 'intentTemplate')
  const timeoutMs = requireTimeout(parsed, taskJsonPath)
  const effortHint = parsed.effortHint
  if (effortHint !== undefined && (typeof effortHint !== 'string' || effortHint.length === 0)) {
    fail(taskJsonPath, 'effortHint', 'expected non-empty string when present')
  }

  let verifyStat
  try {
    verifyStat = statSync(verifyPath)
  } catch (err) {
    throw new Error(`${verifyPath}: failed to stat verify.sh: ${(err as Error).message}`)
  }
  if (!verifyStat.isFile()) {
    fail(verifyPath, 'verify.sh', 'expected file')
  }

  return {
    id,
    class: taskClass as TaskClass,
    ...(effortHint !== undefined ? { effortHint } : {}),
    intentTemplate,
    timeoutMs,
    dir,
  }
}

export function loadTasks(rootDir: string): TaskSpec[] {
  const root = resolve(rootDir)
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name))
    .filter((dir) => existsSync(join(dir, 'task.json')))
    .map((dir) => loadTask(dir))
    .sort((a, b) => a.id.localeCompare(b.id))
}

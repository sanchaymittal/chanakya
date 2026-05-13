import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { stateDir } from '../render/paths.js'

export type Mode = 'chat' | 'cockpit'

function statePath(): string {
  return path.join(stateDir(), 'cnkcli-state.json')
}

interface State {
  mode?: unknown
}

export function readMode(): Mode {
  try {
    const raw = readFileSync(statePath(), 'utf8')
    const parsed = JSON.parse(raw) as State
    if (parsed && typeof parsed === 'object' && parsed.mode === 'cockpit') {
      return 'cockpit'
    }
    return 'chat'
  } catch {
    return 'chat'
  }
}

export function writeMode(mode: Mode): void {
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 })
  let current: Record<string, unknown> = {}
  try {
    const raw = readFileSync(statePath(), 'utf8')
    current = JSON.parse(raw) as Record<string, unknown>
  } catch {
    // File doesn't exist or is invalid JSON, start fresh
  }
  // Guard against null, array, or primitive JSON
  if (typeof current !== 'object' || current === null || Array.isArray(current)) {
    current = {}
  }
  current.mode = mode
  writeFileSync(statePath(), JSON.stringify(current) + '\n')
}

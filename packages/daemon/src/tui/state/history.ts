import { readFileSync } from 'node:fs'
import path from 'node:path'
import { appendPrivateFileSync, writePrivateFileSync } from '@sanchaymittal/cnk-runtime'
import { stateDir } from '../render/paths.js'

export const HISTORY_CAP = 500

function historyPath(): string {
  return path.join(stateDir(), 'cnkcli-history')
}

export function readHistory(): string[] {
  try {
    const raw = readFileSync(historyPath(), 'utf8')
    return raw.split('\n').filter((l) => l.length > 0)
  } catch {
    return []
  }
}

export function appendHistory(line: string): void {
  if (line.trim().length === 0) return
  appendPrivateFileSync(historyPath(), line + '\n')
  // Cap on append: cheap when history is short; rewrite if cap exceeded.
  const lines = readHistory()
  if (lines.length > HISTORY_CAP) {
    const trimmed = lines.slice(lines.length - HISTORY_CAP)
    writePrivateFileSync(historyPath(), trimmed.join('\n') + '\n')
  }
}

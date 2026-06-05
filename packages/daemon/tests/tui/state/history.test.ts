import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { readHistory, appendHistory, HISTORY_CAP } from '../../../src/tui/state/history.js'

describe('prompt history', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cnkcli-hist-'))
    process.env.CNK_HOME = dir
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    delete process.env.CNK_HOME
  })

  it('returns empty array when no history file', () => {
    expect(readHistory()).toEqual([])
  })

  it('appends and reads back in oldest-first order', () => {
    appendHistory('first')
    appendHistory('second')
    appendHistory('third')
    expect(readHistory()).toEqual(['first', 'second', 'third'])
  })

  it('writes prompt history with private file mode', () => {
    appendHistory('private prompt')
    expect(statSync(path.join(dir, 'cnkcli-history')).mode & 0o777).toBe(0o600)
  })

  it(`caps at ${500}`, () => {
    // Pre-populate 599 entries directly to avoid 600 sequential I/O calls
    // (each appendHistory reads+writes the file, making 600 calls very slow under
    // parallel test-file execution). Write lines 0..598 in one shot, then call
    // appendHistory('line-599') to exercise the cap-trim path.
    const histPath = path.join(dir, 'cnkcli-history')
    const lines599 = Array.from({ length: 599 }, (_, i) => `line-${i}`).join('\n') + '\n'
    writeFileSync(histPath, lines599)
    appendHistory('line-599')
    const all = readHistory()
    expect(all.length).toBe(HISTORY_CAP)
    expect(all[0]).toBe('line-100')
    expect(all[all.length - 1]).toBe('line-599')
  })

  it('skips empty + whitespace-only entries', () => {
    appendHistory('keep')
    appendHistory('')
    appendHistory('   ')
    expect(readHistory()).toEqual(['keep'])
  })
})

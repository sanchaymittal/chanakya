import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { readHistory, appendHistory, HISTORY_CAP } from '../../src/state/history.js'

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

  it(`caps at ${500}`, () => {
    for (let i = 0; i < 600; i++) appendHistory(`line-${i}`)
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

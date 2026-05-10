import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, closeDb } from '../../../src/event-protocol/sqlite.js'

let cnkHome: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), `cnk-dir-mode-${Math.random().toString(36).slice(2)}-`))
  // We want openDb to CREATE the dir so we need a non-existent subdir
  cnkHome = join(cnkHome, 'cnk-nested')
  process.env.CNK_HOME = cnkHome
})

afterEach(() => {
  closeDb()
  const parent = cnkHome.replace('/cnk-nested', '')
  rmSync(parent, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('sqlite dir mode (T2-1)', () => {
  it('creates ~/.cnk dir with mode 0o700', () => {
    openDb()
    const mode = statSync(cnkHome).mode & 0o777
    expect(mode).toBe(0o700)
  })
})

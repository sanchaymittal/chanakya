import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('mode state', () => {
  let tmpDir: string
  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'cnkcli-mode-'))
    process.env.CNK_HOME = tmpDir
    mkdirSync(tmpDir, { recursive: true })
  })
  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
    delete process.env.CNK_HOME
  })

  it('readMode defaults to "chat" when state file absent', async () => {
    const { readMode } = await import('../../src/state/mode.js')
    expect(readMode()).toBe('chat')
  })

  it('readMode returns persisted mode', async () => {
    writeFileSync(join(tmpDir, 'cnkcli-state.json'), JSON.stringify({ mode: 'cockpit' }))
    const { readMode } = await import('../../src/state/mode.js')
    expect(readMode()).toBe('cockpit')
  })

  it('writeMode persists', async () => {
    const { readMode, writeMode } = await import('../../src/state/mode.js')
    writeMode('cockpit')
    expect(readMode()).toBe('cockpit')
    writeMode('chat')
    expect(readMode()).toBe('chat')
  })

  it('readMode ignores unknown mode values (defaults to chat)', async () => {
    writeFileSync(join(tmpDir, 'cnkcli-state.json'), JSON.stringify({ mode: 'unknown-mode' }))
    const { readMode } = await import('../../src/state/mode.js')
    expect(readMode()).toBe('chat')
  })
})

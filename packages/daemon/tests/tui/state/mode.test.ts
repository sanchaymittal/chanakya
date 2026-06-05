import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, statSync } from 'node:fs'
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
    const { readMode } = await import('../../../src/tui/state/mode.js')
    expect(readMode()).toBe('chat')
  })

  it('readMode returns persisted mode', async () => {
    writeFileSync(join(tmpDir, 'cnkcli-state.json'), JSON.stringify({ mode: 'cockpit' }))
    const { readMode } = await import('../../../src/tui/state/mode.js')
    expect(readMode()).toBe('cockpit')
  })

  it('writeMode persists', async () => {
    const { readMode, writeMode } = await import('../../../src/tui/state/mode.js')
    writeMode('cockpit')
    expect(readMode()).toBe('cockpit')
    writeMode('chat')
    expect(readMode()).toBe('chat')
  })

  it('writes mode state with private file mode', async () => {
    const { writeMode } = await import('../../../src/tui/state/mode.js')
    writeMode('cockpit')
    expect(statSync(join(tmpDir, 'cnkcli-state.json')).mode & 0o777).toBe(0o600)
  })

  it('readMode ignores unknown mode values (defaults to chat)', async () => {
    writeFileSync(join(tmpDir, 'cnkcli-state.json'), JSON.stringify({ mode: 'unknown-mode' }))
    const { readMode } = await import('../../../src/tui/state/mode.js')
    expect(readMode()).toBe('chat')
  })

  it('writeMode preserves pre-existing fields in state JSON', async () => {
    // Pre-seed state with an unrelated field (mimics active-agent.ts using the same file)
    mkdirSync(join(tmpDir), { recursive: true })
    writeFileSync(
      join(tmpDir, 'cnkcli-state.json'),
      JSON.stringify({ activeAgent: 'claude-code', mode: 'chat' })
    )
    const { writeMode } = await import('../../../src/tui/state/mode.js')
    writeMode('cockpit')
    const raw = JSON.parse(readFileSync(join(tmpDir, 'cnkcli-state.json'), 'utf8'))
    expect(raw.activeAgent).toBe('claude-code')
    expect(raw.mode).toBe('cockpit')
  })

  it('writeMode succeeds even if state file contains null JSON', async () => {
    mkdirSync(join(tmpDir), { recursive: true })
    writeFileSync(
      join(tmpDir, 'cnkcli-state.json'),
      'null'
    )
    const { writeMode, readMode } = await import('../../../src/tui/state/mode.js')
    expect(() => writeMode('cockpit')).not.toThrow()
    expect(readMode()).toBe('cockpit')
  })
})

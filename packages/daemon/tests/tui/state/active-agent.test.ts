import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, writeFileSync as writeFileSyncRaw, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { readActiveAgent, writeActiveAgent } from '../../../src/tui/state/active-agent.js'

describe('active-agent state file', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cnkcli-state-'))
    process.env.CNK_HOME = dir
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    delete process.env.CNK_HOME
  })

  it('returns null when state file is missing', () => {
    expect(readActiveAgent()).toBeNull()
  })

  it('round-trips a valid adapter name', () => {
    writeActiveAgent('codex')
    expect(readActiveAgent()).toBe('codex')
    const raw = readFileSync(path.join(dir, 'cnkcli-state.json'), 'utf8')
    expect(JSON.parse(raw)).toEqual({ activeAgent: 'codex' })
  })

  it('writes active-agent state with private file mode', () => {
    writeActiveAgent('codex')
    expect(statSync(path.join(dir, 'cnkcli-state.json')).mode & 0o777).toBe(0o600)
  })

  it('rejects unknown adapter on write', () => {
    expect(() => writeActiveAgent('not-an-adapter' as never)).toThrow(/unknown adapter/i)
  })

  it('returns null when file is malformed', () => {
    writeActiveAgent('codex')
    const file = path.join(dir, 'cnkcli-state.json')
    writeFileSyncRaw(file, 'not json')
    expect(readActiveAgent()).toBeNull()
  })
})

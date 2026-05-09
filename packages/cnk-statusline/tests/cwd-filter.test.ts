import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { firstLineCwd } from '../src/cwd-filter.js'

let tmp: string

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'cnk-statusline-cwd-'))
  mkdirSync(join(tmp, 'subagents'), { recursive: true })
  process.env.CNK_HOME = tmp
})

afterEach(() => {
  delete process.env.CNK_HOME
  rmSync(tmp, { recursive: true, force: true })
})

function seed(id: string, firstLine: string): void {
  writeFileSync(join(tmp, 'subagents', `${id}.jsonl`), firstLine + '\n')
}

describe('firstLineCwd', () => {
  it('returns cwd from subagent_started event', () => {
    seed('a', JSON.stringify({ id: 1, ts: 'x', event: { type: 'subagent_started', agent: 'codex', cwd: '/repo/x' } }))
    expect(firstLineCwd('a')).toBe('/repo/x')
  })

  it('returns null when first line is not subagent_started', () => {
    seed('a', JSON.stringify({ id: 1, ts: 'x', event: { type: 'agent_init_started' } }))
    expect(firstLineCwd('a')).toBeNull()
  })

  it('returns null on missing file', () => {
    expect(firstLineCwd('does-not-exist')).toBeNull()
  })

  it('returns null on malformed JSON first line', () => {
    seed('a', 'not json')
    expect(firstLineCwd('a')).toBeNull()
  })

  it('returns null on empty file', () => {
    seed('a', '')
    expect(firstLineCwd('a')).toBeNull()
  })

  it('handles long lines without reading whole file', () => {
    const evt = { id: 1, ts: 'x', event: { type: 'subagent_started', agent: 'codex', cwd: '/r' } }
    const noise = 'x'.repeat(50_000)
    seed('a', JSON.stringify(evt) + '\n' + noise)
    expect(firstLineCwd('a')).toBe('/r')
  })
})

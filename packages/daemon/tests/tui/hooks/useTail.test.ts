import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { loadTailEvents } from '../../../src/tui/hooks/useTail.js'

describe('loadTailEvents', () => {
  let dir: string
  const id = '33333333-3333-4333-8333-333333333333'
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cnkcli-tail-'))
    process.env.CNK_HOME = dir
    mkdirSync(path.join(dir, 'subagents'), { recursive: true })
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    delete process.env.CNK_HOME
  })

  it('returns [] when file missing', () => {
    expect(loadTailEvents(id)).toEqual([])
  })

  it('returns parsed events newest-last', () => {
    const file = path.join(dir, 'subagents', `${id}.jsonl`)
    writeFileSync(file, '')
    appendFileSync(file, `{"id":1,"ts":"2026-05-10T00:00:00Z","event":{"type":"subagent_started","agent":"codex","cwd":"/x"}}\n`)
    appendFileSync(file, `{"id":2,"ts":"2026-05-10T00:00:01Z","event":{"type":"thought","text":"hmm"}}\n`)
    const evs = loadTailEvents(id)
    expect(evs.length).toBe(2)
    expect(evs[0].type).toBe('subagent_started')
    expect(evs[1].type).toBe('thought')
  })
})

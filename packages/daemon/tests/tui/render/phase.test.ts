import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tailEvents, classifyPhase, lastEventTs, readAllUsageEvents, readAllEvents } from '../../../src/tui/render/phase.js'
import type { AgentEvent } from '../../../src/tui/render/types.js'

let tmp: string

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'cnk-statusline-phase-'))
  mkdirSync(join(tmp, 'subagents'), { recursive: true })
  process.env.CNK_HOME = tmp
})

afterEach(() => {
  delete process.env.CNK_HOME
  rmSync(tmp, { recursive: true, force: true })
})

function append(id: string, ev: AgentEvent, ts = '2026-05-10T00:00:00Z'): void {
  appendFileSync(
    join(tmp, 'subagents', `${id}.jsonl`),
    JSON.stringify({ id: 1, ts, event: ev }) + '\n',
  )
}

describe('classifyPhase', () => {
  it('returns "thinking" for empty events', () => {
    expect(classifyPhase([])).toBe('thinking')
  })

  it('returns "tool" for unmatched tool_call', () => {
    const events: AgentEvent[] = [
      { type: 'tool_call', callId: 'a' },
      { type: 'thought' },
    ]
    expect(classifyPhase(events)).toBe('tool')
  })

  it('returns "thinking" when all tool_calls have matching results', () => {
    const events: AgentEvent[] = [
      { type: 'tool_call', callId: 'a' },
      { type: 'tool_result', callId: 'a' },
      { type: 'thought' },
    ]
    expect(classifyPhase(events)).toBe('thinking')
  })

  it('returns "tool" when only the most recent tool_call lacks a result', () => {
    const events: AgentEvent[] = [
      { type: 'tool_call', callId: 'a' },
      { type: 'tool_result', callId: 'a' },
      { type: 'tool_call', callId: 'b' },
    ]
    expect(classifyPhase(events)).toBe('tool')
  })

  it('returns "init" when only init events present', () => {
    expect(classifyPhase([{ type: 'agent_init_started' }])).toBe('init')
  })

  it('returns "thinking" for thought-only stream', () => {
    expect(classifyPhase([{ type: 'thought' }, { type: 'thought' }])).toBe('thinking')
  })

  it('returns "thinking" for message after thought', () => {
    expect(classifyPhase([{ type: 'message' }, { type: 'thought' }])).toBe('thinking')
  })
})

describe('tailEvents', () => {
  it('returns [] for missing file', () => {
    expect(tailEvents('does-not-exist')).toEqual([])
  })

  it('parses last events from JSONL', () => {
    append('a', { type: 'tool_call', callId: 'x' })
    append('a', { type: 'tool_result', callId: 'x' })
    append('a', { type: 'thought' })
    const evs = tailEvents('a')
    expect(evs.map((e) => e.type)).toEqual(['tool_call', 'tool_result', 'thought'])
  })

  it('skips malformed lines', () => {
    appendFileSync(join(tmp, 'subagents', 'a.jsonl'), 'not json\n')
    append('a', { type: 'thought' })
    const evs = tailEvents('a')
    expect(evs.map((e) => e.type)).toEqual(['thought'])
  })

  it('reads only last N bytes', () => {
    for (let i = 0; i < 200; i++) {
      append('a', { type: 'thought' })
    }
    append('a', { type: 'tool_call', callId: 'last' })
    const evs = tailEvents('a', 200)
    expect(evs.length).toBeLessThan(200)
    expect(evs[evs.length - 1]).toEqual({ type: 'tool_call', callId: 'last' })
  })
})

describe('readAllEvents', () => {
  it('returns [] for missing file', () => {
    expect(readAllEvents('does-not-exist')).toEqual([])
  })

  it('reads the full JSONL stream, not the tail window', () => {
    append('a', { type: 'message', text: 'first' })
    for (let i = 0; i < 200; i++) {
      append('a', { type: 'thought', text: 'x'.repeat(120) })
    }
    append('a', { type: 'done', summary: 'last' })
    const evs = readAllEvents('a')
    expect(evs[0]).toEqual({ type: 'message', text: 'first' })
    expect(evs[evs.length - 1]).toEqual({ type: 'done', summary: 'last' })
    expect(evs).toHaveLength(202)
  })

  it('skips malformed lines', () => {
    append('a', { type: 'message', text: 'before' })
    appendFileSync(join(tmp, 'subagents', 'a.jsonl'), 'not json\n')
    append('a', { type: 'message', text: 'after' })
    expect(readAllEvents('a').map((event) => event.type)).toEqual(['message', 'message'])
  })
})

describe('lastEventTs', () => {
  it('returns null for missing file', () => {
    expect(lastEventTs('does-not-exist')).toBeNull()
  })

  it('returns ts of last line', () => {
    append('a', { type: 'thought' }, '2026-05-10T00:00:00Z')
    append('a', { type: 'thought' }, '2026-05-10T00:01:00Z')
    expect(lastEventTs('a')).toBe('2026-05-10T00:01:00Z')
  })

  it('returns ts when last line is large (> 4KB tool_result)', () => {
    const big = 'x'.repeat(8000)
    append('a', { type: 'thought' }, '2026-05-10T00:00:00Z')
    appendFileSync(
      join(tmp, 'subagents', 'a.jsonl'),
      JSON.stringify({
        id: 2,
        ts: '2026-05-10T00:01:00Z',
        event: { type: 'tool_result', callId: 'x', result: big },
      }) + '\n',
    )
    expect(lastEventTs('a')).toBe('2026-05-10T00:01:00Z')
  })
})

describe('tailEvents large-line resilience', () => {
  it('parses last event when its line is large', () => {
    const big = 'x'.repeat(20_000)
    append('a', { type: 'thought' })
    appendFileSync(
      join(tmp, 'subagents', 'a.jsonl'),
      JSON.stringify({
        id: 2,
        ts: '2026-05-10T00:01:00Z',
        event: { type: 'tool_result', callId: 'x', result: big },
      }) + '\n',
    )
    const evs = tailEvents('a')
    expect(evs[evs.length - 1]?.type).toBe('tool_result')
  })
})

describe('readAllUsageEvents', () => {
  let tmpRU: string
  let origCnkHome: string | undefined

  beforeEach(() => {
    tmpRU = mkdtempSync(join(tmpdir(), 'cnkcli-phase-usage-test-'))
    origCnkHome = process.env.CNK_HOME
    process.env.CNK_HOME = tmpRU
    mkdirSync(join(tmpRU, 'subagents'), { recursive: true })
  })

  afterEach(() => {
    if (origCnkHome === undefined) {
      delete process.env.CNK_HOME
    } else {
      process.env.CNK_HOME = origCnkHome
    }
    rmSync(tmpRU, { recursive: true, force: true })
  })

  it('returns empty array when JSONL absent', () => {
    expect(readAllUsageEvents('00000000-0000-4000-8000-000000000001')).toEqual([])
  })

  it('returns only usage events from the JSONL', () => {
    const id = '00000000-0000-4000-8000-000000000002'
    const path = join(tmpRU, 'subagents', `${id}.jsonl`)
    const lines = [
      JSON.stringify({ id: 1, ts: '2026-05-14T00:00:00Z', event: { type: 'agent_init_ok' } }),
      JSON.stringify({ id: 2, ts: '2026-05-14T00:00:01Z', event: { type: 'usage', inputTokens: 100, outputTokens: 50 } }),
      JSON.stringify({ id: 3, ts: '2026-05-14T00:00:02Z', event: { type: 'tool_call', name: 'Read', callId: 'a' } }),
      JSON.stringify({ id: 4, ts: '2026-05-14T00:00:03Z', event: { type: 'usage', inputTokens: 200, outputTokens: 75, cachedTokens: 10 } }),
      JSON.stringify({ id: 5, ts: '2026-05-14T00:00:04Z', event: { type: 'done', summary: 'ok' } }),
    ].join('\n') + '\n'
    appendFileSync(path, lines)
    const usage = readAllUsageEvents(id)
    expect(usage).toEqual([
      { type: 'usage', inputTokens: 100, outputTokens: 50, cachedTokens: 0 },
      { type: 'usage', inputTokens: 200, outputTokens: 75, cachedTokens: 10 },
    ])
  })

  it('survives malformed JSONL lines (graceful skip)', () => {
    const id = '00000000-0000-4000-8000-000000000003'
    const path = join(tmpRU, 'subagents', `${id}.jsonl`)
    appendFileSync(path, [
      JSON.stringify({ id: 1, ts: '2026-05-14T00:00:00Z', event: { type: 'usage', inputTokens: 10, outputTokens: 5 } }),
      'this is not json',
      '',
      JSON.stringify({ id: 2, ts: '2026-05-14T00:00:01Z', event: { type: 'usage', inputTokens: 20, outputTokens: 8 } }),
    ].join('\n') + '\n')
    const usage = readAllUsageEvents(id)
    expect(usage).toHaveLength(2)
    expect(usage[0].inputTokens).toBe(10)
    expect(usage[1].inputTokens).toBe(20)
  })
})

describe('firstEventTs', () => {
  const idA = '00000000-0000-4000-8000-000000000001'

  it('returns the ts of the first JSONL line', () => {
    const ts1 = '2026-05-13T10:00:00.000Z'
    const ts2 = '2026-05-13T10:00:30.000Z'
    appendFileSync(
      join(tmp, 'subagents', `${idA}.jsonl`),
      JSON.stringify({ ts: ts1, event: { type: 'subagent_started', agent: 'x', cwd: '/y' } }) + '\n' +
      JSON.stringify({ ts: ts2, event: { type: 'done' } }) + '\n',
    )
    const { firstEventTs } = require('../../../src/tui/render/phase.js')
    expect(firstEventTs(idA)).toBe(ts1)
  })

  it('returns null when file is empty', () => {
    appendFileSync(join(tmp, 'subagents', `${idA}.jsonl`), '')
    const { firstEventTs } = require('../../../src/tui/render/phase.js')
    expect(firstEventTs(idA)).toBeNull()
  })

  it('returns null when first line is malformed JSON', () => {
    appendFileSync(
      join(tmp, 'subagents', `${idA}.jsonl`),
      'not-json\n{"ts":"2026-05-13T10:00:00.000Z","event":{}}\n',
    )
    const { firstEventTs } = require('../../../src/tui/render/phase.js')
    expect(firstEventTs(idA)).toBeNull()
  })

  it('returns null when file does not exist', () => {
    const { firstEventTs } = require('../../../src/tui/render/phase.js')
    expect(firstEventTs('00000000-0000-4000-8000-000000000099')).toBeNull()
  })
})

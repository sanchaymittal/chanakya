import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendEvent, _resetForTests } from '../../src/subagent-store.js'
import { tail } from '../../src/execution/tail.js'

function makeUUID(n: number): string {
  const hex = n.toString(16).padStart(8, '0')
  return `${hex}-0000-4000-8000-000000000000`
}

let tmpHome: string
const subagentId = makeUUID(999)

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), 'cnk-tail-nan-'))
  process.env.CNK_HOME = tmpHome
  _resetForTests()
  appendEvent(subagentId, { type: 'message', text: 'event1' })
  appendEvent(subagentId, { type: 'message', text: 'event2' })
})

afterEach(() => {
  rmSync(tmpHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('tail since NaN guard', () => {
  it('non-numeric since string returns events from start (id=1+), not empty', () => {
    // Before fix: Math.max(0, NaN) = NaN → e.id > NaN = false → empty
    const result = tail({ subagentId, since: 'abc' as any })
    expect(result.events.length).toBeGreaterThan(0)
    expect(result.events[0]!.id).toBe(1)
  })

  it('negative numeric since defaults to 0 (returns all events)', () => {
    const result = tail({ subagentId, since: -5 as any })
    expect(result.events.length).toBeGreaterThan(0)
  })

  it('valid numeric since still works correctly', () => {
    const result = tail({ subagentId, since: 1 })
    // since=1 → events with id > 1 → only event2
    expect(result.events).toHaveLength(1)
    expect(result.events[0]!.id).toBe(2)
  })
})

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('readIntent + getIntent', () => {
  let tmpHome: string
  let originalCnkHome: string | undefined
  beforeEach(async () => {
    vi.resetModules()
    tmpHome = mkdtempSync(join(tmpdir(), 'cnkcli-intent-'))
    originalCnkHome = process.env.CNK_HOME
    process.env.CNK_HOME = tmpHome
    mkdirSync(join(tmpHome, 'subagents'), { recursive: true })
    // Clear cache between tests
    const mod = await import('../../../src/tui/render/intent.js')
    mod._clearIntentCache?.()
  })
  afterEach(() => {
    rmSync(tmpHome, { recursive: true, force: true })
    if (originalCnkHome !== undefined) process.env.CNK_HOME = originalCnkHome
    else delete process.env.CNK_HOME
  })

  const idA = '00000000-0000-4000-8000-000000000001'

  function seed(id: string, event: object, mtimeSec: number): void {
    const path = join(tmpHome, 'subagents', `${id}.jsonl`)
    writeFileSync(path, JSON.stringify({ ts: new Date(mtimeSec * 1000).toISOString(), event }) + '\n')
    utimesSync(path, mtimeSec, mtimeSec)
  }

  it('reads intent from subagent_started event', async () => {
    seed(idA, { type: 'subagent_started', agent: 'claude-code', cwd: '/x', intent: 'review PR' }, 1_000_000)
    const { readIntent } = await import('../../../src/tui/render/intent.js')
    expect(readIntent(idA)).toBe('review PR')
  })

  it('returns null when subagent_started has no intent (old JSONLs)', async () => {
    seed(idA, { type: 'subagent_started', agent: 'claude-code', cwd: '/x' }, 1_000_000)
    const { readIntent } = await import('../../../src/tui/render/intent.js')
    expect(readIntent(idA)).toBeNull()
  })

  it('returns null when first event is not subagent_started', async () => {
    seed(idA, { type: 'thought', text: 'hmm' }, 1_000_000)
    const { readIntent } = await import('../../../src/tui/render/intent.js')
    expect(readIntent(idA)).toBeNull()
  })

  it('returns null for missing file', async () => {
    const { readIntent } = await import('../../../src/tui/render/intent.js')
    expect(readIntent(idA)).toBeNull()
  })

  it('getIntent caches by subagentId+mtimeMs', async () => {
    seed(idA, { type: 'subagent_started', agent: 'x', cwd: '/y', intent: 'cached intent' }, 1_000_000)
    const { getIntent } = await import('../../../src/tui/render/intent.js')
    const first = getIntent(idA, 1_000_000_000)
    expect(first).toBe('cached intent')
    seed(idA, { type: 'subagent_started', agent: 'x', cwd: '/y', intent: 'new intent' }, 1_000_000)
    const second = getIntent(idA, 1_000_000_000)
    expect(second).toBe('cached intent')  // cache hit
    const third = getIntent(idA, 2_000_000_000)
    expect(third).toBe('new intent')  // miss
  })
})

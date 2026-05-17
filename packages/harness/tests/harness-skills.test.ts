import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bootStores, closeStores } from '@sanchaymittal/cnk-event'
import { dispatch, _resetTerminalEmittedForTests } from '../../cnk/src/execution/dispatch.js'
import { _resetForTests as resetSubagentStore } from '@sanchaymittal/cnk-storage'
import { MockAdapter } from '@sanchaymittal/cnk-adapters'
import { applySkillPrelude, buildSkillPrelude } from '../src/harness/skills.js'
import { makeCnkHome } from '../../cnk/tests/helpers/jsonl-fixture.js'

let fix: Awaited<ReturnType<typeof makeCnkHome>>
let work: string

beforeEach(async () => {
  fix = await makeCnkHome()
  work = mkdtempSync(join(tmpdir(), 'cnk-harness-skills-'))
  await bootStores()
  _resetTerminalEmittedForTests()
  resetSubagentStore()
})

afterEach(async () => {
  await closeStores()
  _resetTerminalEmittedForTests()
  resetSubagentStore()
  await fix.cleanup()
  rmSync(work, { recursive: true, force: true })
})

describe('skill manifest propagation', () => {
  it('builds a compact prelude within the byte cap', () => {
    const prelude = buildSkillPrelude([
      {
        name: 'improve-codebase-architecture',
        path: '/Users/sanchaymittal/github/chanakya/.agents/skills/improve-codebase-architecture/SKILL.md',
        note: 'prefer architecture refactors',
        contentHash: 'sha256:abc123',
      },
      {
        name: 'cnk-subagents',
        path: '/Users/sanchaymittal/github/chanakya/.agents/skills/cnk-subagents/SKILL.md',
        note: 'fan out subagents',
      },
    ])
    expect(Buffer.byteLength(prelude, 'utf8')).toBeLessThanOrEqual(1024)
    expect(prelude).toContain('cnk skill manifest:')
    expect(prelude).toContain('improve-codebase-architecture')
    expect(prelude).toContain('cnk-subagents')
  })

  it('applySkillPrelude is idempotent for an already-prefixed intent', () => {
    const manifest = [
      {
        name: 'diagnose',
        path: '/Users/sanchaymittal/github/chanakya/.agents/skills/diagnose/SKILL.md',
        note: 'debug symptoms before fixing',
      },
    ]
    const prefixed = applySkillPrelude('fix the issue', manifest)
    expect(applySkillPrelude(prefixed, manifest)).toBe(prefixed)
  })

  it('dispatch prepends the child adapter intent once', async () => {
    const startSpy = vi.spyOn(MockAdapter.prototype, 'start')
    const manifest = [
      {
        name: 'improve-codebase-architecture',
        path: '/Users/sanchaymittal/github/chanakya/.agents/skills/improve-codebase-architecture/SKILL.md',
        note: 'keep the dispatch seam narrow',
      },
    ]
    try {
      const out = dispatch({
        intent: 'refactor the dispatch seam',
        agent: 'mock',
        notify: [{ kind: 'file', path: join(work, 'terminal.ndjson') }],
        skillManifest: manifest,
        _adapterOptions: { mock: { events: [{ type: 'done', summary: 'ok' }] } },
      })
      await out._pumpPromise
      const startArgs = startSpy.mock.calls[0]?.[0] as { intent: string }
      const expected = applySkillPrelude('refactor the dispatch seam', manifest)
      expect(startArgs.intent).toBe(expected)
      expect(startArgs.intent.match(/cnk skill manifest:/g)).toHaveLength(1)
    } finally {
      startSpy.mockRestore()
    }
  })
})

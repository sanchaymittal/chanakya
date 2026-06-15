import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildEffectiveSpec } from '../src/execution/build-spec.js'
import type { DispatchInput } from '../src/execution/dispatch.js'

const baseInput = (over: Partial<DispatchInput> = {}): DispatchInput => ({
  intent: 'do x',
  agent: 'claude-code',
  ...over,
})

describe('buildEffectiveSpec', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cnk-spec-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  it('injects AGENTS.md from runCwd as projectContext + suppresses global memory', () => {
    writeFileSync(join(dir, 'AGENTS.md'), '# AGENTS.md\nrules here')
    const s = buildEffectiveSpec(baseInput(), dir, false, 'claude-sonnet-4-6')
    expect(s.projectContext?.contractText).toContain('rules here')
    expect(s.projectContext?.loadGlobalUserMemory).toBe(false)
    expect(s.persona).toBe('worker')
  })

  it('falls back to CLAUDE.md when AGENTS.md absent; none when neither', () => {
    writeFileSync(join(dir, 'CLAUDE.md'), 'claude rules')
    expect(buildEffectiveSpec(baseInput(), dir, false, undefined).projectContext?.contractText).toContain('claude rules')
    const empty = mkdtempSync(join(tmpdir(), 'cnk-spec-empty-'))
    expect(buildEffectiveSpec(baseInput(), empty, false, undefined).projectContext?.contractText).toBeUndefined()
    rmSync(empty, { recursive: true, force: true })
  })

  it('maps sandboxMode→confinement.mode + worktree→isolation + effort/model→costBudget', () => {
    const s = buildEffectiveSpec(
      baseInput({ sandboxMode: 'read-only', effort: 'low' as DispatchInput['effort'] }),
      dir, true, 'gpt-5',
    )
    expect(s.confinement?.mode).toBe('read-only')
    expect(s.confinement?.isolation).toBe('worktree')
    expect(s.costBudget?.effort).toBe('low')
    expect(s.costBudget?.model).toBe('gpt-5')
  })

  it('folds legacy skillManifest into spec.skills.available', () => {
    const s = buildEffectiveSpec(baseInput({ skillManifest: [{ name: 'tdd' }] }), dir, false, undefined)
    expect(s.skills?.available).toEqual(['tdd'])
  })

  it('honors a caller-supplied input.spec over defaults', () => {
    writeFileSync(join(dir, 'AGENTS.md'), 'repo')
    const s = buildEffectiveSpec(
      baseInput({ spec: { persona: 'explorer', projectContext: { loadGlobalUserMemory: true } } }),
      dir, false, undefined,
    )
    expect(s.persona).toBe('explorer')
    expect(s.projectContext?.loadGlobalUserMemory).toBe(true)
  })
})

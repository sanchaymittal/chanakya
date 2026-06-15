import { describe, expect, it } from 'vitest'
import { buildAntigravityPersonaPrefix, buildAntigravityAppliedSpec } from '../src/adapters/antigravity.js'

describe('buildAntigravityPersonaPrefix', () => {
  it('no spec → empty string (intent unchanged)', () => {
    expect(buildAntigravityPersonaPrefix(undefined)).toBe('')
  })
  it('reviewer persona + contract → both in prefix', () => {
    const p = buildAntigravityPersonaPrefix({ persona: 'reviewer', projectContext: { contractText: 'CONTRACT_X' } })
    expect(p).toContain('reviewer')
    expect(p).toContain('CONTRACT_X')
  })
  it('custom persona uses personaPrompt', () => {
    expect(buildAntigravityPersonaPrefix({ persona: 'custom', personaPrompt: 'CUSTOM_Y' })).toContain('CUSTOM_Y')
  })
})

describe('buildAntigravityAppliedSpec', () => {
  it('persona prompt-only, skills unsupported, confinement unenforced; low ceiling', () => {
    const a = buildAntigravityAppliedSpec({ persona: 'worker', skills: { preload: ['tdd'] }, confinement: { mode: 'workspace-write' } })
    expect(a.persona.fidelity).toBe('prompt-only')
    expect(a.skills.method).toBe('unsupported')
    expect(a.confinement.enforcedBy).toBe('none')
    expect(a.unsupported).toContain('skills')
    expect(a.unsupported).toContain('confinement')
    expect(a.ceiling).toBeLessThanOrEqual(0.4)
  })
  it('unconfined request is not flagged unsupported (matches reality)', () => {
    const a = buildAntigravityAppliedSpec({ confinement: { mode: 'unconfined' } })
    expect(a.unsupported).not.toContain('confinement')
  })
  it('costBudget.model honored; effort/ephemeral unsupported', () => {
    const a = buildAntigravityAppliedSpec({ costBudget: { model: 'antigravity-gemini-3-flash', effort: 'low', ephemeral: true } })
    expect(a.costBudget.model).toBe('antigravity-gemini-3-flash')
    expect(a.unsupported).toContain('costBudget.effort')
    expect(a.unsupported).toContain('costBudget.ephemeral')
  })
})

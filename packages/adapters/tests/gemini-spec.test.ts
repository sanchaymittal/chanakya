import { describe, expect, it } from 'vitest'
import { applyGeminiProjectContext, buildGeminiAppliedSpec, GeminiAgentAdapter } from '../src/adapters/gemini.js'

describe('buildGeminiAppliedSpec', () => {
  it('contractText present → projectContext.method prompt-prepend', () => {
    const a = buildGeminiAppliedSpec({ projectContext: { contractText: '# AGENTS.md' } })
    expect(a.projectContext.method).toBe('prompt-prepend')
  })

  it('no contractText → projectContext.method none', () => {
    const a = buildGeminiAppliedSpec(undefined)
    expect(a.projectContext.method).toBe('none')
  })

  it('persona requested → marked unsupported (gemini-cli has no persona surface)', () => {
    const a = buildGeminiAppliedSpec({ persona: 'reviewer' })
    expect(a.unsupported).toContain('persona')
    expect(a.persona.fidelity).toBe('prompt-only')
  })

  it('skills requested → marked unsupported', () => {
    const a = buildGeminiAppliedSpec({ skills: { preload: ['code-review'] } })
    expect(a.unsupported).toContain('skills')
    expect(a.skills.method).toBe('unsupported')
  })
})

describe('applyGeminiProjectContext', () => {
  it('no spec → intent unchanged', () => {
    expect(applyGeminiProjectContext('do the thing', undefined)).toBe('do the thing')
  })

  it('no contractText → intent unchanged', () => {
    expect(applyGeminiProjectContext('do the thing', {})).toBe('do the thing')
  })

  it('contractText present → prepended ahead of the intent', () => {
    const out = applyGeminiProjectContext('do the thing', { projectContext: { contractText: '# AGENTS.md contract' } })
    expect(out).toContain('# AGENTS.md contract')
    expect(out.indexOf('# AGENTS.md contract')).toBeLessThan(out.indexOf('do the thing'))
  })
})

describe('GeminiAgentAdapter.planSpec', () => {
  it('delegates to buildGeminiAppliedSpec', () => {
    const ad = new GeminiAgentAdapter()
    const applied = ad.planSpec!({ projectContext: { contractText: '# AGENTS.md' } }, { intent: 'x', cwd: '/tmp' })
    expect(applied.projectContext.method).toBe('prompt-prepend')
  })
})

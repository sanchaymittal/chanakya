import { describe, expect, it } from 'vitest'
import { applyOpencodeProjectContext, buildOpencodeAppliedSpec, OpencodeAgentAdapter } from '../src/adapters/opencode.js'

describe('buildOpencodeAppliedSpec', () => {
  it('contractText present → projectContext.method prompt-prepend', () => {
    const a = buildOpencodeAppliedSpec({ projectContext: { contractText: '# AGENTS.md' } })
    expect(a.projectContext.method).toBe('prompt-prepend')
  })

  it('no contractText → projectContext.method none', () => {
    const a = buildOpencodeAppliedSpec(undefined)
    expect(a.projectContext.method).toBe('none')
  })

  it('persona requested → marked unsupported (opencode build agent has no persona surface)', () => {
    const a = buildOpencodeAppliedSpec({ persona: 'reviewer' })
    expect(a.unsupported).toContain('persona')
    expect(a.persona.fidelity).toBe('prompt-only')
  })

  it('skills requested → marked unsupported', () => {
    const a = buildOpencodeAppliedSpec({ skills: { preload: ['code-review'] } })
    expect(a.unsupported).toContain('skills')
    expect(a.skills.method).toBe('unsupported')
  })
})

describe('applyOpencodeProjectContext', () => {
  it('no spec → intent unchanged', () => {
    expect(applyOpencodeProjectContext('do the thing', undefined)).toBe('do the thing')
  })

  it('no contractText → intent unchanged', () => {
    expect(applyOpencodeProjectContext('do the thing', {})).toBe('do the thing')
  })

  it('contractText present → prepended ahead of the intent', () => {
    const out = applyOpencodeProjectContext('do the thing', { projectContext: { contractText: '# AGENTS.md contract' } })
    expect(out).toContain('# AGENTS.md contract')
    expect(out.indexOf('# AGENTS.md contract')).toBeLessThan(out.indexOf('do the thing'))
  })
})

describe('OpencodeAgentAdapter.planSpec', () => {
  it('delegates to buildOpencodeAppliedSpec', () => {
    const ad = new OpencodeAgentAdapter()
    const applied = ad.planSpec!({ projectContext: { contractText: '# AGENTS.md' } }, { intent: 'x', cwd: '/tmp' })
    expect(applied.projectContext.method).toBe('prompt-prepend')
  })
})

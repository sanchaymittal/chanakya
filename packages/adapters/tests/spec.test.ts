import { describe, expect, it } from 'vitest'
import { emptyAppliedSpec, resolveAppliedSpec, type SubagentSpec } from '../src/spec.js'
import type { AgentAdapter } from '../src/adapter.js'

describe('emptyAppliedSpec', () => {
  it('declares every dimension unsupported with ceiling 0', () => {
    const a = emptyAppliedSpec()
    expect(a.ceiling).toBe(0)
    expect(a.persona.fidelity).toBe('unsupported')
    expect(a.projectContext.method).toBe('none')
    expect(a.skills.method).toBe('unsupported')
    expect(a.confinement.enforcedBy).toBe('none')
    expect(a.costBudget.ephemeral).toBe(false)
    expect(a.unsupported).toEqual(['persona', 'projectContext', 'skills', 'confinement', 'costBudget'])
  })

  it('SubagentSpec is fully optional (empty object compiles)', () => {
    const s: SubagentSpec = {}
    expect(s).toEqual({})
  })
})

describe('resolveAppliedSpec', () => {
  const baseArgs = { intent: 'x', cwd: '/tmp' }

  it('returns emptyAppliedSpec when the adapter has no planSpec', () => {
    const adapter = { name: 'mock' } as unknown as AgentAdapter
    expect(resolveAppliedSpec(adapter, undefined, baseArgs).ceiling).toBe(0)
  })

  it('delegates to the adapter planSpec when present', () => {
    const adapter = {
      name: 'fake',
      planSpec: () => ({ ...emptyAppliedSpec(), ceiling: 0.5 }),
    } as unknown as AgentAdapter
    expect(resolveAppliedSpec(adapter, {}, baseArgs).ceiling).toBe(0.5)
  })
})

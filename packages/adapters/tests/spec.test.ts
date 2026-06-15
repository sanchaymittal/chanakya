import { describe, expect, it } from 'vitest'
import { emptyAppliedSpec, type SubagentSpec } from '../src/spec.js'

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

import { describe, expect, it } from 'vitest'
import { buildClaudeAppliedSpec } from '../src/adapters/claude.js'

describe('buildClaudeAppliedSpec', () => {
  it('native persona + native-preload skills + permission-rules confinement → high ceiling', () => {
    const a = buildClaudeAppliedSpec({
      persona: 'reviewer',
      skills: { preload: ['code-review'] },
      confinement: { mode: 'workspace-write' },
      projectContext: { contractText: '# AGENTS.md', loadGlobalUserMemory: false },
    })
    expect(a.persona.fidelity).toBe('native')
    expect(a.persona.appliedAs).toBe('reviewer')
    expect(a.skills.method).toBe('native-preload')
    expect(a.skills.preloaded).toEqual(['code-review'])
    expect(a.projectContext.method).toBe('prompt-prepend')
    expect(a.projectContext.globalMemorySuppressed).toBe(true)
    expect(a.confinement.enforcedBy).toBe('permission-rules')
    expect(a.ceiling).toBeGreaterThanOrEqual(0.9)
    expect(a.unsupported).not.toContain('skills')
  })

  it('marks codex-only cost knobs unsupported on claude', () => {
    const a = buildClaudeAppliedSpec({ costBudget: { ephemeral: true, maxConcurrency: 4 } })
    expect(a.costBudget.ephemeral).toBe(false)
    expect(a.unsupported).toContain('costBudget.ephemeral')
    expect(a.unsupported).toContain('costBudget.maxConcurrency')
  })

  it('empty spec → unconfined/none and low ceiling', () => {
    const a = buildClaudeAppliedSpec(undefined)
    expect(a.confinement.enforcedBy).toBe('none')
    expect(a.persona.appliedAs).toBe('worker')
  })
})

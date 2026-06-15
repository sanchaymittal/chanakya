import { describe, expect, it } from 'vitest'
import { buildCodexAppliedSpec, buildCodexPersonaPrefix, buildCodexStartOptions } from '../src/adapters/codex.js'

describe('buildCodexAppliedSpec', () => {
  it('reproduced persona + os-sandbox + config-enable skills; ceiling 0.85 when fully honored', () => {
    const a = buildCodexAppliedSpec({
      persona: 'reviewer',
      skills: { preload: ['code-review'] },
      confinement: { mode: 'workspace-write' },
      projectContext: { contractText: '# AGENTS.md' },
    })
    expect(a.persona.fidelity).toBe('reproduced')
    expect(a.persona.appliedAs).toBe('reviewer')
    expect(a.skills.method).toBe('config-enable')
    expect(a.projectContext.method).toBe('prompt-prepend')
    expect(a.confinement.enforcedBy).toBe('os-sandbox')
    expect(a.ceiling).toBeCloseTo(0.85)
    expect(a.unsupported).toEqual([])
  })

  it('marks SDK-0.128-unsupported cost knobs', () => {
    const a = buildCodexAppliedSpec({ costBudget: { ephemeral: true, maxConcurrency: 4, maxDepth: 2 } })
    expect(a.costBudget.ephemeral).toBe(false)
    expect(a.unsupported).toContain('costBudget.ephemeral')
    expect(a.unsupported).toContain('costBudget.maxConcurrency')
    expect(a.unsupported).toContain('costBudget.maxDepth')
  })

  it('maxTurns unsupported (ThreadOptions has no maxTurns field)', () => {
    const a = buildCodexAppliedSpec({ costBudget: { maxTurns: 3 } })
    expect(a.unsupported).toContain('costBudget.maxTurns')
  })

  it('unconfined → enforcedBy none', () => {
    expect(buildCodexAppliedSpec({ confinement: { mode: 'unconfined' } }).confinement.enforcedBy).toBe('none')
  })
})

describe('buildCodexPersonaPrefix', () => {
  it('no spec → empty string (back-compat: intent unchanged)', () => {
    expect(buildCodexPersonaPrefix(undefined)).toBe('')
  })
  it('reviewer persona → read-only instruction prefix', () => {
    expect(buildCodexPersonaPrefix({ persona: 'reviewer' })).toContain('reviewer')
  })
  it('custom persona uses personaPrompt; includes contract + skills', () => {
    const p = buildCodexPersonaPrefix({
      persona: 'custom',
      personaPrompt: 'CUSTOM_BODY',
      projectContext: { contractText: 'CONTRACT' },
      skills: { preload: ['tdd', 'debug'] },
    })
    expect(p).toContain('CUSTOM_BODY')
    expect(p).toContain('CONTRACT')
    expect(p).toContain('tdd, debug')
  })
  it('personaPrompt only (no persona key) uses personaPrompt as fallback, not worker preset', () => {
    const p = buildCodexPersonaPrefix({
      personaPrompt: 'ONLY_PROMPT',
    })
    expect(p).toContain('ONLY_PROMPT')
    expect(p).not.toContain('worker')
  })

  it('custom persona without personaPrompt → intentionally returns empty string (silent no-op)', () => {
    const p = buildCodexPersonaPrefix({
      persona: 'custom',
      // no personaPrompt supplied
    })
    expect(p).toBe('')
  })
})

describe('buildCodexAppliedSpec undefined baseline', () => {
  it('undefined spec → worker, workspace-write, fidelity reproduced, ceiling 0.85, unsupported []', () => {
    const a = buildCodexAppliedSpec(undefined)
    expect(a.persona.requested).toBe(undefined)
    expect(a.persona.appliedAs).toBe('worker')
    expect(a.persona.fidelity).toBe('reproduced')
    expect(a.confinement.mode).toBe('workspace-write')
    expect(a.confinement.enforcedBy).toBe('os-sandbox')
    expect(a.costBudget.ephemeral).toBe(false)
    expect(a.ceiling).toBeCloseTo(0.85)
    expect(a.unsupported).toEqual([])
  })
})

describe('buildCodexStartOptions — spec → ThreadOptions', () => {
  it('no spec → unchanged baseline (workspace-write, never, no extras)', () => {
    const o = buildCodexStartOptions({})
    expect(o.sandboxMode).toBe('workspace-write')
    expect(o.approvalPolicy).toBe('never')
    expect(o.skipGitRepoCheck).toBe(false)
    expect(o.model).toBeUndefined()
    expect(o.modelReasoningEffort).toBeUndefined()
    expect(o.additionalDirectories).toBeUndefined()
    expect(o.networkAccessEnabled).toBeUndefined()
  })

  it('confinement.mode read-only → sandbox read-only; unconfined → danger-full-access; workspace-write preserves', () => {
    expect(buildCodexStartOptions({}, { confinement: { mode: 'read-only' } }).sandboxMode).toBe('read-only')
    expect(buildCodexStartOptions({}, { confinement: { mode: 'unconfined' } }).sandboxMode).toBe('danger-full-access')
    expect(buildCodexStartOptions({}, { confinement: { mode: 'workspace-write' } }).sandboxMode).toBe('workspace-write')
  })

  it('spec confinement overrides non-default opts.sandboxMode', () => {
    const o = buildCodexStartOptions(
      { sandboxMode: 'danger-full-access' },
      { confinement: { mode: 'read-only' } }
    )
    expect(o.sandboxMode).toBe('read-only')
  })

  it('costBudget.effort max → xhigh; writableRoots/network/model threaded', () => {
    const o = buildCodexStartOptions({}, {
      costBudget: { effort: 'max', model: 'gpt-5' },
      confinement: { mode: 'workspace-write', writableRoots: ['/tmp/x'], network: true },
    })
    expect(o.modelReasoningEffort).toBe('xhigh')
    expect(o.additionalDirectories).toEqual(['/tmp/x'])
    expect(o.networkAccessEnabled).toBe(true)
    expect(o.model).toBe('gpt-5')
  })

  it('effort passthrough: high → high, medium → medium, low → low', () => {
    expect(buildCodexStartOptions({}, { costBudget: { effort: 'high' } }).modelReasoningEffort).toBe('high')
    expect(buildCodexStartOptions({}, { costBudget: { effort: 'medium' } }).modelReasoningEffort).toBe('medium')
    expect(buildCodexStartOptions({}, { costBudget: { effort: 'low' } }).modelReasoningEffort).toBe('low')
    expect(buildCodexStartOptions({}, { costBudget: { effort: 'xhigh' } }).modelReasoningEffort).toBe('xhigh')
  })
})

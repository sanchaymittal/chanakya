import { describe, expect, it } from 'vitest'
import { buildAntigravityPersonaPrefix, buildAntigravityAppliedSpec, buildAntigravityCommand, AntigravityAgentAdapter } from '../src/adapters/antigravity.js'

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
  it('persona prompt-only, skills unsupported, terminal sandboxed; file confinement unsupported', () => {
    const a = buildAntigravityAppliedSpec({ persona: 'worker', skills: { preload: ['tdd'] }, confinement: { mode: 'workspace-write' } })
    expect(a.persona.fidelity).toBe('prompt-only')
    expect(a.skills.method).toBe('unsupported')
    expect(a.confinement.enforcedBy).toBe('os-sandbox')
    expect(a.unsupported).toContain('skills')
    expect(a.unsupported).toContain('confinement.fileAccess')
    expect(a.ceiling).toBeLessThanOrEqual(0.45)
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

describe('buildAntigravityCommand — spec honored', () => {
  it('no spec → unchanged baseline (intent verbatim, no --model)', () => {
    const c = buildAntigravityCommand({ intent: 'hello', cwd: '/tmp' })
    const printArg = c.args.find((a) => a.startsWith('--print='))
    expect(printArg).toBe('--print=hello')
    expect(c.args).not.toContain('--model')
  })
  it('persona + contract prepended to --print; costBudget.model → --model', () => {
    const c = buildAntigravityCommand({
      intent: 'do x', cwd: '/tmp',
      spec: { persona: 'reviewer', projectContext: { contractText: 'CONTRACT_Z' }, costBudget: { model: 'antigravity-gemini-3-flash' } },
    })
    const printArg = c.args.find((a) => a.startsWith('--print='))!
    expect(printArg).toContain('reviewer')
    expect(printArg).toContain('CONTRACT_Z')
    expect(printArg).toContain('do x')
    const mi = c.args.indexOf('--model')
    expect(c.args[mi + 1]).toBe('antigravity-gemini-3-flash')
  })
  it('workspace-write confinement adds agy terminal sandbox and workspace prompt contract', () => {
    const c = buildAntigravityCommand({
      intent: 'do x', cwd: '/repo',
      spec: { confinement: { mode: 'workspace-write' } },
    })
    expect(c.args).toContain('--sandbox')
    expect(c.args).toContain('--dangerously-skip-permissions')
    const printArg = c.args.find((a) => a.startsWith('--print='))!
    expect(printArg).toContain('Workspace root: /repo')
    expect(printArg).toContain('only writable workspace')
  })
  it('read-only confinement adds sandbox and avoids unattended permission bypass', () => {
    const c = buildAntigravityCommand({
      intent: 'inspect x', cwd: '/repo',
      spec: { confinement: { mode: 'read-only' } },
    })
    expect(c.args).toContain('--sandbox')
    expect(c.args).not.toContain('--dangerously-skip-permissions')
    const printArg = c.args.find((a) => a.startsWith('--print='))!
    expect(printArg).toContain('Read and inspect only')
  })
})

describe('AntigravityAgentAdapter.planSpec', () => {
  it('delegates to buildAntigravityAppliedSpec', () => {
    const ad = new AntigravityAgentAdapter()
    const a = ad.planSpec!({ persona: 'explorer' }, { intent: 'x', cwd: '/tmp' })
    expect(a.persona.appliedAs).toBe('explorer')
    expect(a.persona.fidelity).toBe('prompt-only')
  })
})

import { describe, expect, it } from 'vitest'
import { buildClaudeAppliedSpec, buildClaudeQueryOptions, ClaudeAgentAdapter } from '../src/adapters/claude.js'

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

describe('buildClaudeQueryOptions — spec honored', () => {
  it('no spec → unchanged baseline (bypassPermissions, cnk-default agent, Skill in tools)', () => {
    const o = buildClaudeQueryOptions({}, { cwd: '/tmp' })
    expect(o.permissionMode).toBe('bypassPermissions')
    expect(o.agents['cnk-default'].tools).toContain('Skill')
    expect((o as Record<string, unknown>).settingSources).toBeUndefined()
  })

  it('explorer persona → haiku + read-only tools + preset prompt', () => {
    const o = buildClaudeQueryOptions({}, { cwd: '/tmp', spec: { persona: 'explorer' } })
    expect(o.model).toBe('claude-haiku-4-5-20251001')
    const def = o.agents[o.agent]
    expect(def.tools).not.toContain('Edit')
    expect(def.prompt).toContain('explorer')
  })

  it('skills.preload → agent def carries skills (non-deprecated channel)', () => {
    const o = buildClaudeQueryOptions({}, { cwd: '/tmp', spec: { skills: { preload: ['code-review'] } } })
    expect((o.agents[o.agent] as Record<string, unknown>).skills).toEqual(['code-review'])
  })

  it('loadGlobalUserMemory:false → settingSources [] (suppress global CLAUDE.md leak)', () => {
    const o = buildClaudeQueryOptions({}, { cwd: '/tmp', spec: { projectContext: { loadGlobalUserMemory: false } } })
    expect((o as Record<string, unknown>).settingSources).toEqual([])
  })

  it('projectContext.contractText → injected into the AGENT prompt (reaches subagent; appendSystemPrompt does not)', () => {
    const o = buildClaudeQueryOptions({}, { cwd: '/tmp', spec: { projectContext: { contractText: '# AGENTS.md contract' } } })
    // Must be on the agent's own prompt — top-level appendSystemPrompt is ignored in subagent shape.
    expect(o.agents[o.agent].prompt).toContain('# AGENTS.md contract')
    expect((o as Record<string, unknown>).appendSystemPrompt).toBeUndefined()
  })

  it('costBudget.effort + maxTurns → on the agent def', () => {
    const o = buildClaudeQueryOptions({}, { cwd: '/tmp', spec: { costBudget: { effort: 'low', maxTurns: 8 } } })
    const def = o.agents[o.agent] as Record<string, unknown>
    expect(def.effort).toBe('low')
    expect(def.maxTurns).toBe(8)
  })
})

describe('ClaudeAgentAdapter.planSpec', () => {
  it('delegates to buildClaudeAppliedSpec', () => {
    const ad = new ClaudeAgentAdapter()
    const applied = ad.planSpec!({ persona: 'explorer', confinement: { mode: 'read-only' } }, { intent: 'x', cwd: '/tmp' })
    expect(applied.persona.appliedAs).toBe('explorer')
    expect(applied.confinement.enforcedBy).toBe('permission-rules')
  })
})

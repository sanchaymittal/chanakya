import { describe, expect, it } from 'vitest'
import { buildCodexAppliedSpec, buildCodexPersonaPrefix, buildCodexStartOptions, CodexAgentAdapter } from '../src/adapters/codex.js'
import type { AgentEvent } from '../src/adapter.js'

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

describe('CodexAgentAdapter.planSpec', () => {
  it('delegates to buildCodexAppliedSpec', () => {
    const ad = new CodexAgentAdapter()
    const a = ad.planSpec!({ persona: 'explorer', confinement: { mode: 'read-only' } }, { intent: 'x', cwd: '/tmp' })
    expect(a.persona.appliedAs).toBe('explorer')
    expect(a.persona.fidelity).toBe('reproduced')
    expect(a.confinement.enforcedBy).toBe('os-sandbox')
  })
})

describe('CodexAgentAdapter.start — spec applied to thread (via fake SDK)', () => {
  it('persona prefix prepended to intent + ThreadOptions threaded', async () => {
    const ad = new CodexAgentAdapter()
    let capturedThreadOpts: Record<string, unknown> | undefined
    let capturedInput: string | undefined
    ad._loadCodex = async () => ({
      Codex: class {
        constructor(_o: Record<string, unknown>) {}
        startThread(o: Record<string, unknown>) {
          capturedThreadOpts = o
          return {
            runStreamed: async (input: string, _opts: { signal: AbortSignal }) => {
              capturedInput = input
              return { events: (async function* () {})() }
            },
          }
        }
      },
    })
    const it2 = ad.start({
      intent: 'do the thing',
      cwd: '/tmp',
      spec: {
        persona: 'reviewer',
        confinement: { mode: 'read-only', writableRoots: ['/tmp/spec-root'], network: true },
        costBudget: { effort: 'low' },
      },
    })
    for await (const _ of it2) { /* drain */ }
    expect(capturedInput).toContain('reviewer')
    expect(capturedInput).toContain('do the thing')
    expect(capturedThreadOpts?.sandboxMode).toBe('read-only')
    expect(capturedThreadOpts?.modelReasoningEffort).toBe('low')
    expect(capturedThreadOpts?.additionalDirectories).toEqual(['/tmp/spec-root'])
    expect(capturedThreadOpts?.networkAccessEnabled).toBe(true)
  })

  it('no spec and no args.model preserves undefined startThread model', async () => {
    const ad = new CodexAgentAdapter()
    let capturedThreadOpts: Record<string, unknown> | undefined
    let capturedInput: string | undefined
    ad._loadCodex = async () => ({
      Codex: class {
        constructor(_o: Record<string, unknown>) {}
        startThread(o: Record<string, unknown>) {
          capturedThreadOpts = o
          return {
            runStreamed: async (input: string, _opts: { signal: AbortSignal }) => {
              capturedInput = input
              return { events: (async function* () {})() }
            },
          }
        }
      },
    })

    for await (const _ of ad.start({ intent: 'do the thing', cwd: '/tmp' })) { /* drain */ }

    expect(capturedInput).toBe('do the thing')
    expect(capturedThreadOpts?.model).toBeUndefined()
  })

  it('uses spec costBudget.model for ThreadOptions and session usage when args.model differs', async () => {
    const ad = new CodexAgentAdapter()
    let capturedThreadOpts: Record<string, unknown> | undefined
    ad._loadCodex = async () => ({
      Codex: class {
        constructor(_o: Record<string, unknown>) {}
        startThread(o: Record<string, unknown>) {
          capturedThreadOpts = o
          return {
            runStreamed: async (_input: string, _opts: { signal: AbortSignal }) => ({
              events: (async function* () {
                yield { type: 'thread.started', thread_id: 'ses_spec_model' }
                yield {
                  type: 'turn.completed',
                  usage: { input_tokens: 10, output_tokens: 2, cached_input_tokens: 1, reasoning_output_tokens: 0 },
                }
              })(),
            }),
          }
        }
      },
    })

    const events: AgentEvent[] = []
    for await (const e of ad.start({
      intent: 'do the thing',
      cwd: '/tmp',
      model: 'gpt-5.4',
      spec: { costBudget: { model: 'gpt-5.5' } },
    })) {
      events.push(e)
    }

    const sessionUsage = (events.filter(e => e.type === 'usage') as Extract<AgentEvent, { type: 'usage' }>[])
      .find(u => u.sessionLevel === true)
    expect(capturedThreadOpts?.model).toBe('gpt-5.5')
    expect(sessionUsage?.model).toBe('gpt-5.5')
  })
})

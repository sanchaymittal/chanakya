import { describe, expect, it } from 'vitest'
import { validateDispatchInput } from '../src/execution/dispatch-contract.js'

describe('dispatch contract', () => {
  it('rejects missing notify[]', () => {
    expect(() =>
      validateDispatchInput({ intent: 'task', agent: 'mock' }),
    ).toThrow(/notify\[\] required/)
  })

  it('rejects empty notify: []', () => {
    expect(() =>
      validateDispatchInput({ intent: 'task', agent: 'mock', notify: [] }),
    ).toThrow(/notify\[\] required/)
  })

  it('accepts valid minimal input', () => {
    const result = validateDispatchInput({
      intent: 'do something',
      agent: 'mock',
      notify: [{ kind: 'file', path: '/tmp/x.json' }],
    })
    expect(result.intent).toBe('do something')
    expect(result.agent).toBe('mock')
  })

  it('rejects invalid agent strings', () => {
    expect(() =>
      validateDispatchInput({
        intent: 'do something',
        agent: 'not-real',
        notify: [{ kind: 'file', path: '/tmp/x.json' }],
      }),
    ).toThrow(/agent/)
  })

  it('passes through valid permissionMode', () => {
    const result = validateDispatchInput({
      intent: 'task',
      agent: 'mock',
      permissionMode: 'bypassPermissions',
      notify: [{ kind: 'file', path: '/tmp/x.json' }],
    })
    expect(result.permissionMode).toBe('bypassPermissions')
  })

  it('passes through parentAgent + routePreference for native routing', () => {
    const result = validateDispatchInput({
      intent: 'task',
      agent: 'codex',
      parentAgent: 'codex',
      routePreference: 'native',
      notify: [{ kind: 'file', path: '/tmp/x.json' }],
    })
    expect(result.parentAgent).toBe('codex')
    expect(result.routePreference).toBe('native')
  })

  it('rejects native route preference when parentAgent does not match', () => {
    expect(() =>
      validateDispatchInput({
        intent: 'task',
        agent: 'codex',
        parentAgent: 'gemini',
        routePreference: 'native',
        notify: [{ kind: 'file', path: '/tmp/x.json' }],
      }),
    ).toThrow(/parentAgent to match agent/)
  })

  it('normalizes skills[] into internal skillManifest[]', () => {
    const result = validateDispatchInput({
      intent: 'task',
      agent: 'mock',
      skills: [
        {
          name: 'improve-codebase-architecture',
          path: '/tmp/skills/improve-codebase-architecture.md',
          note: 'use for deep refactors',
          contentHash: 'sha256:deadbeef',
        },
      ],
      notify: [{ kind: 'file', path: '/tmp/x.json' }],
    })
    expect(result.skillManifest).toEqual([
      {
        name: 'improve-codebase-architecture',
        path: '/tmp/skills/improve-codebase-architecture.md',
        note: 'use for deep refactors',
        contentHash: 'sha256:deadbeef',
      },
    ])
    expect((result as Record<string, unknown>).skills).toBeUndefined()
  })

  it('rejects non-absolute skill paths', () => {
    expect(() =>
      validateDispatchInput({
        intent: 'task',
        agent: 'mock',
        skills: [{ name: 'diagnose', path: 'relative/skill.md' }],
        notify: [{ kind: 'file', path: '/tmp/x.json' }],
      }),
    ).toThrow(/absolute local path/)
  })

  it('validates retryPolicy and worktreeBase', () => {
    const valid = validateDispatchInput({
      intent: 'task',
      agent: 'mock',
      notify: [{ kind: 'file', path: '/tmp/x.json' }],
      retryPolicy: { maxRetries: 3 },
      worktreeBase: 'main',
    })
    expect(valid.retryPolicy).toEqual({ maxRetries: 3 })
    expect(valid.worktreeBase).toBe('main')

    expect(() =>
      validateDispatchInput({
        intent: 'task',
        agent: 'mock',
        notify: [{ kind: 'file', path: '/tmp/x.json' }],
        retryPolicy: { maxRetries: -1 },
      }),
    ).toThrow(/non-negative integer/)

    expect(() =>
      validateDispatchInput({
        intent: 'task',
        agent: 'mock',
        notify: [{ kind: 'file', path: '/tmp/x.json' }],
        worktreeBase: '',
      }),
    ).toThrow(/worktreeBase/)

    expect(() =>
      validateDispatchInput({
        intent: 'task',
        agent: 'mock',
        notify: [{ kind: 'file', path: '/tmp/x.json' }],
        worktreeBase: '--detach',
      }),
    ).toThrow(/worktreeBase/)

    const validCwd = validateDispatchInput({
      intent: 'task',
      agent: 'mock',
      notify: [{ kind: 'file', path: '/tmp/x.json' }],
      cwd: '/tmp/x//y/',
    })
    expect(validCwd.cwd).toBe('/tmp/x//y/')
  })
})

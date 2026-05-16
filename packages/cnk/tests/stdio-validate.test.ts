/**
 * Tests for DispatchInput validation in stdio-server.ts
 * Covers: empty intent, oversized intent, path-traversal cwd,
 * invalid agent enum, missing required fields, valid input passes.
 */

import { describe, expect, it } from 'vitest'
import { validateDispatchInput } from '../src/mcp/tool-defs.js'

describe('validateDispatchInput', () => {
  it('throws on empty intent', () => {
    expect(() =>
      validateDispatchInput({ intent: '', agent: 'mock' }),
    ).toThrow(/intent/)
  })

  it('throws on intent exceeding 256KB', () => {
    expect(() =>
      validateDispatchInput({ intent: 'x'.repeat(262145), agent: 'mock' }),
    ).toThrow(/intent/)
  })

  it('throws when intent missing', () => {
    expect(() =>
      validateDispatchInput({ agent: 'mock' } as unknown as Record<string, unknown>),
    ).toThrow(/intent/)
  })

  it('throws when agent missing', () => {
    expect(() =>
      validateDispatchInput({ intent: 'do something' } as unknown as Record<string, unknown>),
    ).toThrow(/agent/)
  })

  it('throws on unknown agent string', () => {
    expect(() =>
      validateDispatchInput({ intent: 'do something', agent: 'not-real' }),
    ).toThrow(/agent/)
  })

  it('throws on path-traversal cwd with ..', () => {
    expect(() =>
      validateDispatchInput({ intent: 'do something', agent: 'mock', cwd: '../../etc/passwd' }),
    ).toThrow(/cwd/)
  })

  it('throws on relative cwd (not absolute)', () => {
    expect(() =>
      validateDispatchInput({ intent: 'do something', agent: 'mock', cwd: 'relative/path' }),
    ).toThrow(/cwd/)
  })

  it('accepts valid minimal input', () => {
    const result = validateDispatchInput({ intent: 'do something', agent: 'mock', notify: [{ kind: 'file', path: '/tmp/x.json' }] })
    expect(result.intent).toBe('do something')
    expect(result.agent).toBe('mock')
  })

  it('accepts valid input with absolute cwd', () => {
    const result = validateDispatchInput({ intent: 'task', agent: 'mock', cwd: '/tmp/workspace', notify: [{ kind: 'file', path: '/tmp/x.json' }] })
    expect(result.cwd).toBe('/tmp/workspace')
  })

  it('accepts valid permissionMode', () => {
    const result = validateDispatchInput({ intent: 'task', agent: 'mock', permissionMode: 'bypassPermissions', notify: [{ kind: 'file', path: '/tmp/x.json' }] })
    expect(result.permissionMode).toBe('bypassPermissions')
  })

  it('throws on invalid permissionMode', () => {
    expect(() =>
      validateDispatchInput({ intent: 'task', agent: 'mock', permissionMode: 'sudo' }),
    ).toThrow(/permissionMode/)
  })

  it('accepts valid sandboxMode', () => {
    const result = validateDispatchInput({ intent: 'task', agent: 'mock', sandboxMode: 'read-only', notify: [{ kind: 'file', path: '/tmp/x.json' }] })
    expect(result.sandboxMode).toBe('read-only')
  })

  it('throws on invalid sandboxMode', () => {
    expect(() =>
      validateDispatchInput({ intent: 'task', agent: 'mock', sandboxMode: 'unrestricted' }),
    ).toThrow(/sandboxMode/)
  })

  it('accepts valid effort', () => {
    const result = validateDispatchInput({ intent: 'task', agent: 'mock', effort: 'xhigh', notify: [{ kind: 'file', path: '/tmp/x.json' }] })
    expect(result.effort).toBe('xhigh')
  })

  it('throws on invalid effort', () => {
    expect(() =>
      validateDispatchInput({ intent: 'task', agent: 'mock', effort: 'turbo', notify: [{ kind: 'file', path: '/tmp/x.json' }] }),
    ).toThrow(/effort/)
  })

  it('accepts all valid agent values', () => {
    const agents = ['antigravity', 'claude-code', 'codex', 'gemini', 'mock', 'opencode']
    for (const agent of agents) {
      expect(() => validateDispatchInput({ intent: 'task', agent, notify: [{ kind: 'file', path: '/tmp/x.json' }] })).not.toThrow()
    }
  })

  it('passes through optional model string', () => {
    const result = validateDispatchInput({ intent: 'task', agent: 'mock', model: 'sonnet', notify: [{ kind: 'file', path: '/tmp/x.json' }] })
    expect(result.model).toBe('sonnet')
  })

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
})

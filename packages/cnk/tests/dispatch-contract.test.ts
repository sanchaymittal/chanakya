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
})

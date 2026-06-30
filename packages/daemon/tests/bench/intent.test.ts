import { describe, expect, it } from 'vitest'
import { renderIntent } from '../../src/bench/intent.js'

describe('renderIntent', () => {
  it('substitutes workspace and id tokens', () => {
    expect(renderIntent('write {{id}} at {{workspace}}', {
      id: 'edit-localized-file-write',
      workspace: '/tmp/cnk-bench',
    })).toBe('write edit-localized-file-write at /tmp/cnk-bench')
  })

  it('throws when a template token remains unresolved', () => {
    expect(() => renderIntent('write {{id}} at {{workspace}}', {
      id: 'edit-localized-file-write',
    })).toThrow(/unresolved.*workspace/i)
  })
})

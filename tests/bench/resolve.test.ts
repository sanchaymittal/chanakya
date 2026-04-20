import { describe, it, expect, vi } from 'vitest'
import { resolveAlias } from '../../src/bench/resolve'

describe('resolveAlias pipeline', () => {
  it('resolves via user aliases', async () => {
    const probe = vi.fn().mockResolvedValue(false)
    const res = await resolveAlias('our-id', 'user-file', { 'our-id': 'real-id' }, probe)
    expect(res).toEqual({ strategy: 'user-file', resolvedId: 'real-id' })
    expect(probe).not.toHaveBeenCalled()
  })

  it('resolves via exact match', async () => {
    const probe = vi.fn().mockResolvedValue(true)
    const res = await resolveAlias('model-a', 'exact', {}, probe)
    expect(res).toEqual({ strategy: 'exact', resolvedId: 'model-a' })
    expect(probe).toHaveBeenCalledWith('model-a')
  })

  it('resolves via strip-prefix heuristic', async () => {
    const probe = vi.fn().mockImplementation(id => id === 'model-a')
    const res = await resolveAlias('wrapper-model-a', 'strip-prefix', {}, probe)
    expect(res).toEqual({ strategy: 'strip-prefix', resolvedId: 'model-a' })
  })

  it('resolves via strip-suffix heuristic', async () => {
    const probe = vi.fn().mockImplementation(id => id === 'model-a')
    const res = await resolveAlias('model-a-v1', 'strip-suffix', {}, probe)
    expect(res).toEqual({ strategy: 'strip-suffix', resolvedId: 'model-a' })
  })

  it('resolves via date-strip heuristic', async () => {
    const probe = vi.fn().mockImplementation(id => id === 'model-a')
    const res = await resolveAlias('model-a-2024-01-01', 'date-strip', {}, probe)
    expect(res).toEqual({ strategy: 'date-strip', resolvedId: 'model-a' })
  })

  it('returns null when all strategies fail', async () => {
    const probe = vi.fn().mockResolvedValue(false)
    const res = await resolveAlias('unknown', 'null', {}, probe)
    expect(res).toEqual({ strategy: 'null', resolvedId: null })
  })
})

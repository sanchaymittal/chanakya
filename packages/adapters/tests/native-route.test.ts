import { describe, expect, it } from 'vitest'
import { selectRouteType, isNativeRouteCandidate } from '../../harness/src/harness/native-route.js'

describe('native route selection', () => {
  it('selects native for codex parent-to-child pairs under auto', () => {
    expect(isNativeRouteCandidate('codex', 'codex')).toBe(true)
    expect(selectRouteType({ agent: 'codex', parentAgent: 'codex' }).routeType).toBe('native')
  })

  it('forces relay when requested', () => {
    expect(selectRouteType({ agent: 'codex', parentAgent: 'codex', routePreference: 'relay' }).routeType).toBe('relay')
  })

  it('selects relay for non-native-capable adapters', () => {
    expect(isNativeRouteCandidate('gemini', 'gemini')).toBe(false)
    expect(selectRouteType({ agent: 'gemini', parentAgent: 'gemini' }).routeType).toBe('relay')
  })

  it('rejects native preference when the provider cannot do a same-provider child', () => {
    expect(() => selectRouteType({ agent: 'gemini', parentAgent: 'gemini', routePreference: 'native' })).toThrow(/native route requested/i)
  })
})

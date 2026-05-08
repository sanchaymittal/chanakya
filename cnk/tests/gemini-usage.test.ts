import { describe, expect, it } from 'vitest'
import { pickPrimaryModel, buildSessionUsage } from '../src/adapters/gemini.js'

describe('pickPrimaryModel', () => {
  it('returns fallback when models map is empty', () => {
    expect(pickPrimaryModel({}, 'auto-gemini-3')).toBe('auto-gemini-3')
  })

  it('returns fallback when models map missing entirely', () => {
    expect(pickPrimaryModel(undefined, 'auto-gemini-3')).toBe('auto-gemini-3')
  })

  it('returns sole model name when only one entry', () => {
    expect(
      pickPrimaryModel({ 'gemini-2.5-flash': { input_tokens: 100 } }, 'auto'),
    ).toBe('gemini-2.5-flash')
  })

  it('picks the entry with the largest input_tokens', () => {
    expect(
      pickPrimaryModel(
        {
          'gemini-2.5-flash-lite': { input_tokens: 761 },
          'gemini-3-flash-preview': { input_tokens: 19538 },
        },
        'auto',
      ),
    ).toBe('gemini-3-flash-preview')
  })

  it('treats missing input_tokens as zero', () => {
    expect(
      pickPrimaryModel(
        {
          'a': {},
          'b': { input_tokens: 5 },
        },
        'fallback',
      ),
    ).toBe('b')
  })

  it('returns undefined when both models map and fallback are absent', () => {
    expect(pickPrimaryModel({}, undefined)).toBeUndefined()
  })

  it('on tie returns first-encountered entry (insertion order)', () => {
    expect(
      pickPrimaryModel(
        { 'a': { input_tokens: 100 }, 'b': { input_tokens: 100 } },
        'fallback',
      ),
    ).toBe('a')
  })
})

describe('buildSessionUsage', () => {
  const baseState = { sessionId: 'sess-1', modelFromInit: 'auto-gemini-3', lastAssistantText: '' }

  it('synthesizes session-level usage with all harvested fields', () => {
    const evt = buildSessionUsage(baseState, {
      total_tokens: 20884,
      input_tokens: 20299,
      output_tokens: 33,
      cached: 0,
      duration_ms: 5883,
      tool_calls: 0,
      models: {
        'gemini-2.5-flash-lite': { input_tokens: 761 },
        'gemini-3-flash-preview': { input_tokens: 19538 },
      },
    })
    expect(evt).toMatchObject({
      type: 'usage',
      sessionLevel: true,
      inputTokens: 20299,
      outputTokens: 33,
      cachedTokens: 0,
      durationMs: 5883,
      numTurns: 0,
      model: 'gemini-3-flash-preview',
      sessionId: 'sess-1',
      costUsd: 0,
      serviceTier: 'free-oauth',
    })
  })

  it('falls back to modelFromInit when stats.models is empty', () => {
    const evt = buildSessionUsage(baseState, {
      input_tokens: 100,
      output_tokens: 5,
      cached: 0,
    })
    expect(evt).toMatchObject({ model: 'auto-gemini-3' })
  })

  it('handles undefined stats — emits zero tokens, undefined extras, still sets cost+tier+sessionLevel', () => {
    const evt = buildSessionUsage(baseState, undefined)
    expect(evt).toMatchObject({
      type: 'usage',
      sessionLevel: true,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      costUsd: 0,
      serviceTier: 'free-oauth',
      model: 'auto-gemini-3',
      sessionId: 'sess-1',
    })
    // durationMs / numTurns must be undefined (not 0) when not present in stats.
    expect((evt as { durationMs?: number }).durationMs).toBeUndefined()
    expect((evt as { numTurns?: number }).numTurns).toBeUndefined()
  })
})

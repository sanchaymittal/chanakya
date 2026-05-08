import { describe, expect, it } from 'vitest'
import { pickPrimaryModel } from '../src/adapters/gemini.js'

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

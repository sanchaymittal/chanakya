import { describe, expect, it, vi } from 'vitest'
import { pickPrimaryModel, buildSessionUsage, harvestGeminiReasoningTokens } from '../src/adapters/gemini.js'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

vi.mock('node:fs')
vi.mock('node:os')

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
      input: 16776, // New field to be used as inputTokens
      output_tokens: 33,
      cached: 3523,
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
      inputTokens: 16776, // Must match stats.input
      outputTokens: 33,
      cachedTokens: 3523,
      cacheCreationInputTokens: 0,
      ephemeral5mInputTokens: 0,
      ephemeral1hInputTokens: 0,
      durationMs: 5883,
      numTurns: 0,
      model: 'gemini-3-flash-preview',
      sessionId: 'sess-1',
      costUsd: 0,
      serviceTier: 'free-oauth',
    })
  })

  it('falls back to input_tokens when input is missing', () => {
    const evt = buildSessionUsage(baseState, {
      input_tokens: 100,
      output_tokens: 5,
      cached: 0,
    })
    expect(evt).toMatchObject({ inputTokens: 100 })
  })

  it('falls back to modelFromInit when stats.models is empty', () => {
    const evt = buildSessionUsage(baseState, {
      input_tokens: 100,
      output_tokens: 5,
      cached: 0,
    })
    expect(evt).toMatchObject({ model: 'auto-gemini-3' })
  })

  it('handles undefined stats — emits zero tokens + zero claude-shape fields, still sets cost+tier+sessionLevel', () => {
    const evt = buildSessionUsage(baseState, undefined)
    expect(evt).toMatchObject({
      type: 'usage',
      sessionLevel: true,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      cacheCreationInputTokens: 0,
      ephemeral5mInputTokens: 0,
      ephemeral1hInputTokens: 0,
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

describe('harvestGeminiReasoningTokens', () => {
  const sessionId = 'abcdef1234567890'
  const slice = 'abcdef12'
  const home = '/Users/test'

  it('returns undefined when no session file found', () => {
    vi.mocked(os.homedir).mockReturnValue(home)
    vi.mocked(fs.readdirSync).mockImplementation(((p: any) => {
      if (p === path.join(home, '.gemini/tmp')) return ['proj1']
      if (p === path.join(home, '.gemini/tmp/proj1/chats')) return []
      return []
    }) as any)

    const result = harvestGeminiReasoningTokens(sessionId)
    expect(result).toBeUndefined()
  })

  it('sums thoughts across gemini messages in matching session file', () => {
    vi.mocked(os.homedir).mockReturnValue(home)
    const sessionFile = `session-2026-05-09T10-00-${slice}.json`

    vi.mocked(fs.readdirSync).mockImplementation(((p: any) => {
      if (p === path.join(home, '.gemini/tmp')) return ['proj1']
      if (p === path.join(home, '.gemini/tmp/proj1/chats')) return [sessionFile]
      return []
    }) as any)

    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      sessionId,
      messages: [
        { type: 'user', content: 'hi' },
        { type: 'gemini', tokens: { thoughts: 10 } },
        { type: 'gemini', tokens: { thoughts: 20 } },
        { type: 'gemini' }, // skip
        { type: 'other' } // skip
      ]
    }))

    const result = harvestGeminiReasoningTokens(sessionId)
    expect(result).toBe(30)
  })

  it('returns undefined if sessionId mismatch', () => {
    vi.mocked(os.homedir).mockReturnValue(home)
    const sessionFile = `session-2026-05-09T10-00-${slice}.json`

    vi.mocked(fs.readdirSync).mockImplementation(((p: any) => {
      if (p === path.join(home, '.gemini/tmp')) return ['proj1']
      if (p === path.join(home, '.gemini/tmp/proj1/chats')) return [sessionFile]
      return []
    }) as any)

    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      sessionId: 'wrong',
      messages: [{ type: 'gemini', tokens: { thoughts: 10 } }]
    }))

    const result = harvestGeminiReasoningTokens(sessionId)
    expect(result).toBeUndefined()
  })

  it('returns undefined on malformed JSON or FS error', () => {
    vi.mocked(os.homedir).mockReturnValue(home)
    vi.mocked(fs.readdirSync).mockImplementation(() => {
      throw new Error('FS fail')
    })

    const result = harvestGeminiReasoningTokens(sessionId)
    expect(result).toBeUndefined()
  })
})

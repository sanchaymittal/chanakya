import { describe, it, expect } from 'vitest'
import { parseGeminiTokens, parseClaudeTokens } from '../../src/runtime/token-parser'

describe('parseGeminiTokens', () => {
  it('parses single model JSON output', () => {
    const stdout = JSON.stringify({
      session_id: 'abc',
      response: 'hi',
      stats: {
        models: {
          'gemini-2.5-flash': {
            tokens: { input: 100, prompt: 200, candidates: 50, cached: 100, total: 250, thoughts: 0 }
          }
        }
      }
    })
    expect(parseGeminiTokens(stdout)).toEqual({ input_tokens: 200, output_tokens: 50, cached_tokens: 100 })
  })

  it('sums across multiple models', () => {
    const stdout = JSON.stringify({
      stats: {
        models: {
          'model-a': { tokens: { prompt: 100, candidates: 20, cached: 50 } },
          'model-b': { tokens: { prompt: 200, candidates: 30, cached: 80 } }
        }
      }
    })
    expect(parseGeminiTokens(stdout)).toEqual({ input_tokens: 300, output_tokens: 50, cached_tokens: 130 })
  })

  it('returns ZERO for non-JSON stdout', () => {
    expect(parseGeminiTokens('plain text')).toEqual({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 })
  })

  it('returns ZERO when stats field missing', () => {
    expect(parseGeminiTokens(JSON.stringify({ response: 'hi' }))).toEqual({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 })
  })
})

describe('parseClaudeTokens', () => {
  it('extracts token counts from stream-json result event', () => {
    const stdout = [
      '{"type":"system","subtype":"init","session_id":"abc"}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"hello"}]}}',
      '{"type":"result","subtype":"success","cost_usd":0.01,"usage":{"input_tokens":500,"output_tokens":200,"cache_creation_input_tokens":0,"cache_read_input_tokens":80}}',
    ].join('\n')
    const result = parseClaudeTokens(stdout)
    expect(result.input_tokens).toBe(500)
    expect(result.output_tokens).toBe(200)
    expect(result.cached_tokens).toBe(80)
  })

  it('returns zeros when no result event in stdout', () => {
    const result = parseClaudeTokens('{"type":"system","subtype":"init"}')
    expect(result).toEqual({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 })
  })

  it('returns zeros on empty stdout', () => {
    const result = parseClaudeTokens('')
    expect(result).toEqual({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 })
  })

  it('handles malformed lines gracefully', () => {
    const stdout = 'not json\n{"type":"result","usage":{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":0}}\n'
    const result = parseClaudeTokens(stdout)
    expect(result.input_tokens).toBe(10)
    expect(result.output_tokens).toBe(5)
    expect(result.cached_tokens).toBe(0)
  })

  it('uses last result event when multiple appear', () => {
    const stdout = [
      '{"type":"result","usage":{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0}}',
      '{"type":"result","usage":{"input_tokens":999,"output_tokens":888,"cache_read_input_tokens":10}}',
    ].join('\n')
    const result = parseClaudeTokens(stdout)
    expect(result.input_tokens).toBe(999)
    expect(result.output_tokens).toBe(888)
    expect(result.cached_tokens).toBe(10)
  })
})

import { describe, it, expect } from 'vitest'
import { parseGeminiTokens, parseClaudeTokens } from '../../src/runtime/token-parser'

describe('parseGeminiTokens', () => {
  it('extracts token counts from valid usageMetadata JSON', () => {
    const stderr = `Some log line\n{"usageMetadata":{"promptTokenCount":1234,"candidatesTokenCount":567,"cachedContentTokenCount":89}}\n`
    const result = parseGeminiTokens(stderr)
    expect(result.input_tokens).toBe(1234)
    expect(result.output_tokens).toBe(567)
    expect(result.cached_tokens).toBe(89)
  })

  it('returns zeros when usageMetadata absent', () => {
    const result = parseGeminiTokens('no usage data here')
    expect(result).toEqual({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 })
  })

  it('returns zeros on malformed JSON', () => {
    const result = parseGeminiTokens('{"usageMetadata": broken json}')
    expect(result).toEqual({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 })
  })

  it('handles missing cachedContentTokenCount gracefully', () => {
    const stderr = `{"usageMetadata":{"promptTokenCount":100,"candidatesTokenCount":50}}`
    const result = parseGeminiTokens(stderr)
    expect(result.input_tokens).toBe(100)
    expect(result.output_tokens).toBe(50)
    expect(result.cached_tokens).toBe(0)
  })

  it('handles empty string input', () => {
    const result = parseGeminiTokens('')
    expect(result).toEqual({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 })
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

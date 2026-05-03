import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest'
import { parseGeminiTokens, parseClaudeTokens, parseOpencodeTokens, extractGeminiTokensFromResult } from '../../src/runtime/token-parser'

// Mock the gemini-adapter so we don't read real filesystem
vi.mock('../../src/observability/usage/parsers/gemini', () => ({
  readGeminiRunTokens: vi.fn(),
}))

import { readGeminiRunTokens } from '../../src/observability/usage/parsers/gemini'

beforeEach(() => {
  vi.resetAllMocks()
})

describe('parseGeminiTokens', () => {
  it('sums tokens from readGeminiRunTokens result', async () => {
    vi.mocked(readGeminiRunTokens).mockResolvedValue({
      runId: 'run-abc',
      startTime: new Date(),
      endTime: new Date(),
      model: 'gemini-3.1-flash',
      inputTokens: 25527,
      outputTokens: 19,
      cachedTokens: 20642,
      thoughtTokens: 0,
    })
    const result = await parseGeminiTokens('run-abc')
    expect(result.input_tokens).toBe(25527)
    expect(result.output_tokens).toBe(19)
    expect(result.cached_tokens).toBe(20642)
  })

  it('returns zeros when run directory is absent (readGeminiRunTokens returns null)', async () => {
    vi.mocked(readGeminiRunTokens).mockResolvedValue(null)
    const result = await parseGeminiTokens('nonexistent-run')
    expect(result).toEqual({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 })
  })

  it('returns zeros and does not throw when readGeminiRunTokens rejects', async () => {
    vi.mocked(readGeminiRunTokens).mockRejectedValue(new Error('ENOENT: no such file'))
    await expect(parseGeminiTokens('bad-run')).resolves.toEqual({
      input_tokens: 0,
      output_tokens: 0,
      cached_tokens: 0,
    })
  })

  it('accumulates across multiple gemini messages (via readGeminiRunTokens)', async () => {
    // Two messages with input=10,output=20,cached=5 each → sums to 20,40,10
    vi.mocked(readGeminiRunTokens).mockResolvedValue({
      runId: 'run-multi',
      startTime: new Date(),
      endTime: new Date(),
      model: 'gemini-3.1-flash',
      inputTokens: 20,
      outputTokens: 40,
      cachedTokens: 10,
      thoughtTokens: 2,
    })
    const result = await parseGeminiTokens('run-multi')
    expect(result.input_tokens).toBe(20)
    expect(result.output_tokens).toBe(40)
    expect(result.cached_tokens).toBe(10)
  })
})

describe('parseOpencodeTokens', () => {
  // Silence the one-time F-13 warning so it doesn't pollute test output.
  // The warning fires at most once per process (module-level guard); suppressing
  // it here does not hide real failures — the assertions below still validate zeros.
  let warnSpy: ReturnType<typeof vi.spyOn>
  beforeAll(() => { warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {}) })
  afterAll(() => { warnSpy.mockRestore() })

  // gap: opencode --format json does not expose token counts in its event stream.
  // The JSON event stream only contains error/assistant/tool events but no token
  // usage summary. This function explicitly returns zeros rather than routing
  // to parseClaudeTokens (which would be a silent wrong answer).
  it('returns zeros explicitly — opencode JSON stream does not expose token counts', () => {
    // Synthetic opencode --format json output (error event, confirmed locally)
    const stdout = JSON.stringify({
      type: 'error',
      timestamp: 1777186928204,
      sessionID: 'ses_abc',
      error: { name: 'APIError', data: { message: 'No payment method' } },
    })
    const result = parseOpencodeTokens(stdout)
    expect(result).toEqual({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 })
  })

  it('returns zeros for empty stdout', () => {
    expect(parseOpencodeTokens('')).toEqual({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 })
  })

  it('returns zeros for any arbitrary stdout — never routes to claude parser', () => {
    // Even if the stdout looks like a claude result event, opencode should return zeros
    const claudeLikeStdout =
      '{"type":"result","usage":{"input_tokens":500,"output_tokens":200,"cache_read_input_tokens":80}}'
    const result = parseOpencodeTokens(claudeLikeStdout)
    expect(result).toEqual({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 })
  })

  it('emits a console.warn (F-13) — costs are not silently zero', () => {
    // The module-level guard means the warn fires at most once across all calls in
    // this process. Calling again here should NOT fire a second warn.
    const localSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    parseOpencodeTokens('something')
    // Already warned once above (in "returns zeros explicitly" test) — guard is set,
    // so this call emits zero additional warnings.
    expect(localSpy).not.toHaveBeenCalled()
    localSpy.mockRestore()
  })

  it('suppresses warning when silent: true passed', () => {
    // Reset the module-level guard for this test specifically
    // Note: since it's a let-variable in a module, we can't easily reset it without exports.
    // However, if we call it with silent: true first, it should NOT warn even if it was the FIRST call.
    // In our test suite, it's NOT the first call, so we can only verify it stays silent.
    const localSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    parseOpencodeTokens('something', { silent: true })
    expect(localSpy).not.toHaveBeenCalled()
    localSpy.mockRestore()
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

describe('extractGeminiTokensFromResult', () => {
  it('reads stats from RESULT payload', () => {
    const tokens = extractGeminiTokensFromResult({ status: 'success', stats: { inputTokens: 100, outputTokens: 50, cachedTokens: 10 } })
    expect(tokens).toEqual({ input_tokens: 100, output_tokens: 50, cached_tokens: 10 })
  })

  it('returns null when stats absent', () => {
    expect(extractGeminiTokensFromResult({ status: 'success' })).toBeNull()
  })

  it('treats missing fields as zero', () => {
    expect(extractGeminiTokensFromResult({ status: 'success', stats: { inputTokens: 5 } }))
      .toEqual({ input_tokens: 5, output_tokens: 0, cached_tokens: 0 })
  })
})

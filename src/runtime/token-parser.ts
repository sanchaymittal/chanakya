export interface TokenCounts {
  input_tokens: number
  output_tokens: number
  cached_tokens: number
}

const ZERO: TokenCounts = { input_tokens: 0, output_tokens: 0, cached_tokens: 0 }

/**
 * Parse Gemini CLI stderr for token usage.
 * Gemini emits a JSON line to stderr at end of run:
 *   {"usageMetadata":{"promptTokenCount":N,"candidatesTokenCount":N,"cachedContentTokenCount":N}}
 */
export function parseGeminiTokens(stderr: string): TokenCounts {
  for (const line of stderr.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed.includes('usageMetadata')) continue
    try {
      const parsed = JSON.parse(trimmed) as {
        usageMetadata?: {
          promptTokenCount?: number
          candidatesTokenCount?: number
          cachedContentTokenCount?: number
        }
      }
      if (!parsed.usageMetadata) continue
      return {
        input_tokens: parsed.usageMetadata.promptTokenCount ?? 0,
        output_tokens: parsed.usageMetadata.candidatesTokenCount ?? 0,
        cached_tokens: parsed.usageMetadata.cachedContentTokenCount ?? 0,
      }
    } catch {
      // skip malformed lines
    }
  }
  return { ...ZERO }
}

/**
 * Parse Claude CLI stdout (--output-format stream-json) for token usage.
 * Claude emits newline-delimited JSON events. The final result event contains usage:
 *   {"type":"result","usage":{"input_tokens":N,"output_tokens":N,"cache_read_input_tokens":N}}
 */
export function parseClaudeTokens(stdout: string): TokenCounts {
  let result: TokenCounts = { ...ZERO }
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as {
        type?: string
        usage?: {
          input_tokens?: number
          output_tokens?: number
          cache_read_input_tokens?: number
        }
      }
      if (parsed.type === 'result' && parsed.usage) {
        result = {
          input_tokens: parsed.usage.input_tokens ?? 0,
          output_tokens: parsed.usage.output_tokens ?? 0,
          cached_tokens: parsed.usage.cache_read_input_tokens ?? 0,
        }
      }
    } catch {
      // skip malformed lines
    }
  }
  return result
}

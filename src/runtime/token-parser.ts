export interface TokenCounts {
  input_tokens: number
  output_tokens: number
  cached_tokens: number
}

const ZERO: TokenCounts = { input_tokens: 0, output_tokens: 0, cached_tokens: 0 }

/**
 * Parse Gemini CLI stderr for token usage.
 * It is expected to find a line of the format:
 *   Usage: promptTokenCount=N, candidatesTokenCount=N, cachedContentTokenCount=N
 */
export function parseGeminiTokens(stdout: string): TokenCounts {
  const match = stdout.match(/\{[\s\S]*?"stats"\s*:[\s\S]*\}/)
  if (!match) return { ...ZERO }
  try {
    const data = JSON.parse(match[0]) as {
      stats?: {
        models?: Record<string, { tokens?: { prompt?: number; candidates?: number; cached?: number } }>
      }
    }
    const models = Object.values(data.stats?.models ?? {})
    let input = 0, output = 0, cached = 0
    for (const m of models) {
      input += m.tokens?.prompt ?? 0
      output += m.tokens?.candidates ?? 0
      cached += m.tokens?.cached ?? 0
    }
    return { input_tokens: input, output_tokens: output, cached_tokens: cached }
  } catch {
    return { ...ZERO }
  }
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

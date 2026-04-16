export interface TokenCounts {
  input_tokens: number
  output_tokens: number
  cached_tokens: number
}

const ZERO: TokenCounts = { input_tokens: 0, output_tokens: 0, cached_tokens: 0 }

/**
 * Parse Gemini CLI stdout for token usage.
 *
 * NOTE: Gemini CLI in MCP agent mode does not emit token stats to stdout.
 * The --output-format stream-json result event (which contains stats) only
 * appears at natural process exit, which never occurs in chanakya's agent mode
 * (Gemini is killed after task_complete, not allowed to exit naturally).
 *
 * Until a better mechanism exists (e.g. direct Gemini API calls), this always
 * returns zero. Gemini token counts show as 0 in `chanakya tokens`.
 */
export function parseGeminiTokens(_stdout: string): TokenCounts {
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

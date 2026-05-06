import { readGeminiRunTokens } from '../observability/usage/parsers/gemini'
import type { GeminiResultEvent } from './gemini-stream-json-parser.types'

export interface TokenCounts {
  input_tokens: number
  output_tokens: number
  cached_tokens: number
}

const ZERO: TokenCounts = { input_tokens: 0, output_tokens: 0, cached_tokens: 0 }

/**
 * Parse Gemini token usage by reading ~/.gemini/tmp/<runId>/chats/*.json and
 * summing msg.tokens across all messages of type "gemini".
 *
 * Real schema (confirmed from ~/.gemini/tmp/ inspection):
 *   { sessionId, startTime, lastUpdated, messages: Array<{
 *       type: 'user' | 'gemini', tokens?: { input, output, cached, thoughts, tool, total }
 *     }>
 *   }
 *
 * Falls back to zeros if the run directory is absent or any parse error occurs.
 * Logs at debug level on failure; never throws.
 */
export async function parseGeminiTokens(runId: string): Promise<TokenCounts> {
  try {
    const result = await readGeminiRunTokens(runId)
    if (!result) return { ...ZERO }
    return {
      input_tokens: result.inputTokens,
      output_tokens: result.outputTokens,
      cached_tokens: result.cachedTokens,
    }
  } catch (err) {
    // debug-level: token extraction is best-effort, never crash the harness
    if (process.env.DEBUG) {
      console.debug('[token-parser] parseGeminiTokens failed for runId=%s: %s', runId, err)
    }
    return { ...ZERO }
  }
}

/**
 * Parse Claude CLI stdout (--output-format stream-json) for token usage.
 * Claude emits newline-delimited JSON events. The final result event contains usage:
 *   {"type":"result","usage":{"input_tokens":N,"output_tokens":N,"cache_read_input_tokens":N}}
 *
 * Walk from END so a truncated line at the buffer boundary (where the rolling buffer
 * dropped the start of a long line) doesn't mask the last well-formed result event.
 */
export function parseClaudeTokens(stdout: string): TokenCounts {
  const lines = stdout.split('\n')
  // Walk from end — the result event is always last; O(1) in the common case and
  // robust when the buffer was truncated (dropping content from the start).
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim()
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
        return {
          input_tokens: parsed.usage.input_tokens ?? 0,
          output_tokens: parsed.usage.output_tokens ?? 0,
          cached_tokens: parsed.usage.cache_read_input_tokens ?? 0,
        }
      }
    } catch {
      // skip malformed lines
    }
  }
  return { ...ZERO }
}

/**
 * Parse opencode token usage from stdout (--format json mode).
 *
 * gap: opencode --format json emits NDJSON events (confirmed via local inspection).
 * The error event shape is {"type":"error","timestamp":...,"sessionID":"...","error":{...}}.
 * A successful run event schema was not verifiable locally due to billing restrictions.
 * The opencode HTTP API does not surface token counts in the JSON event stream.
 * Until the schema is confirmed, this returns zeros explicitly.
 *
 * If opencode exposes token counts in a future version, inspect the "result" or
 * "assistant" event in --format json output and update this function.
 *
 * Audit ref: F-13 (2026-04-29 code audit)
 */
let _opencodeWarnedOnce = false
export function parseOpencodeTokens(_stdout: string, options?: { silent?: boolean }): TokenCounts {
  if (!_opencodeWarnedOnce && !options?.silent) {
    _opencodeWarnedOnce = true
    console.warn('[chanakya] opencode token counts unavailable — cost roll-ups for opencode runs will show $0 (F-13)')
  }
  return { ...ZERO }
}

/**
 * Extract Gemini token counts from the terminal RESULT event emitted by
 * `--output-format stream-json`. Returns null when `stats` is absent so that
 * Task 7's fallback logic can distinguish "no stats in stream" from "zero tokens".
 *
 * Pure — no I/O.  Number() coercion tolerates stringified fields.
 */
export function extractGeminiTokensFromResult(
  payload: Pick<GeminiResultEvent, 'status' | 'stats'>
): TokenCounts | null {
  if (!payload.stats) return null
  return {
    input_tokens: Number(payload.stats.inputTokens ?? 0),
    output_tokens: Number(payload.stats.outputTokens ?? 0),
    cached_tokens: Number(payload.stats.cachedTokens ?? 0),
  }
}

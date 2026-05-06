/**
 * Gemini CLI `--output-format stream-json` event union.
 * Source: packages/cli/src/config/config.ts:361-366 + nonInteractiveCli.ts in google-gemini/gemini-cli.
 *
 * Field shapes are best-effort transcriptions; the live binary is the source of truth.
 * Unknown fields are tolerated (parser uses Record<string, unknown> at the wire layer).
 */

export type GeminiStreamJsonEvent =
  | GeminiInitEvent
  | GeminiMessageEvent
  | GeminiToolUseEvent
  | GeminiToolResultEvent
  | GeminiErrorEvent
  | GeminiResultEvent

export interface GeminiInitEvent {
  type: 'INIT'
  sessionId: string
  /** Additional metadata fields (model, version) tolerated but not required. */
  [key: string]: unknown
}

export interface GeminiMessageEvent {
  type: 'MESSAGE'
  role: 'user' | 'assistant' | 'system'
  content: string
}

export interface GeminiToolUseEvent {
  type: 'TOOL_USE'
  toolName: string
  toolId: string
  parameters: Record<string, unknown>
}

export interface GeminiToolResultEvent {
  type: 'TOOL_RESULT'
  toolId: string
  status: 'success' | 'failure' | string
  output: string
}

export interface GeminiErrorEvent {
  type: 'ERROR'
  severity: 'info' | 'warn' | 'error' | 'fatal' | string
  message: string
}

export interface GeminiResultEvent {
  type: 'RESULT'
  status: 'success' | 'failure' | string
  stats?: {
    inputTokens?: number
    outputTokens?: number
    cachedTokens?: number
    totalTokens?: number
  }
}

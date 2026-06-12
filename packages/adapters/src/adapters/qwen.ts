import type {
  AgentAdapter,
  AgentAdapterStartArgs,
  AgentErrorKind,
  AgentEvent,
} from '../adapter.js'
import { HeadlessCliAgentAdapter, type HeadlessCliCommand } from './headless-cli.js'

const DEFAULT_QWEN_MODELS = [
  'qwen3-coder-plus',
  'qwen3.6-plus',
] as const



export interface QwenTranslatorState {
  model: string
  sessionId?: string
  lastAssistantText: string
  partialText: string
  sawPartial: boolean
  startedAt: number
}

export function createQwenTranslatorState(model: string = DEFAULT_QWEN_MODELS[0]): QwenTranslatorState {
  return {
    model,
    lastAssistantText: '',
    partialText: '',
    sawPartial: false,
    startedAt: Date.now(),
  }
}

export function buildQwenSpawnArgs(input: {
  intent: string
  model?: string
}): string[] {
  const args = [
    '-p',
    input.intent,
    '--output-format',
    'stream-json',
    '--include-partial-messages',
    '--yolo',
  ]
  if (input.model) args.push('--model', input.model)
  return args
}

export function translateQwenEvent(
  event: Record<string, unknown>,
  state: QwenTranslatorState,
): AgentEvent[] {
  if (typeof event.session_id === 'string') state.sessionId = event.session_id

  switch (event.type) {
    case 'system':
      return []
    case 'assistant':
      return translateAssistantEvent(event, state)
    case 'result':
      return translateResultEvent(event, state)
    default:
      return []
  }
}

export class QwenAgentAdapter extends HeadlessCliAgentAdapter {
  constructor() {
    super({
      name: 'qwen',
      defaultModels: DEFAULT_QWEN_MODELS,
      buildCommand(args): HeadlessCliCommand {
        return {
          command: 'qwen',
          args: buildQwenSpawnArgs({ intent: args.intent, model: args.model }),
        }
      },
      createInitialState(args) {
        return createQwenTranslatorState(args.model ?? DEFAULT_QWEN_MODELS[0])
      },
      parseLine(line, state) {
        const trimmed = line.trim()
        if (!trimmed) return null
        try {
          const parsed = JSON.parse(trimmed)
          if (typeof parsed.type === 'string') {
            return translateQwenEvent(parsed, state)
          }
        } catch (err) {
          return [{ type: 'thought', text: `qwen stream-json parse error: ${err instanceof Error ? err.message : String(err)}; line=${trimmed}` }]
        }
        return null
      },
      onClose(state, code, signal, stderrText) {
        if (code === 0) {
          return [
            buildQwenUsage({}, state),
            { type: 'done', summary: state.lastAssistantText },
          ]
        }
        const detail = stderrText.trim()
        const message = `qwen exited with code ${code ?? 'unknown'}${detail ? `: ${detail}` : ''}`
        return [{ type: 'error', ...classifyQwenError(message) }]
      }
    })
  }
}

function translateAssistantEvent(
  event: Record<string, unknown>,
  state: QwenTranslatorState,
): AgentEvent[] {
  const partial = extractPartialText(event)
  if (partial !== null) {
    state.sawPartial = true
    state.partialText += partial
    state.lastAssistantText = state.partialText
    return [{ type: 'message', text: partial }]
  }

  const text = extractMessageText(event.message)
  if (text === null || text.length === 0) return []
  state.lastAssistantText = text
  // Use startsWith for dedup: if Qwen reformats the final message with minor
  // whitespace differences, exact equality would re-emit. startsWith covers
  // the common case where the final message begins with the accumulated partials.
  if (state.sawPartial && text.startsWith(state.partialText)) {
    const extra = text.slice(state.partialText.length)
    return extra.length > 0 ? [{ type: 'message', text: extra }] : []
  }
  return [{ type: 'message', text }]
}

function translateResultEvent(
  event: Record<string, unknown>,
  state: QwenTranslatorState,
): AgentEvent[] {
  const subtype = typeof event.subtype === 'string' ? event.subtype : 'success'
  if (subtype !== 'success') {
    return [{ type: 'error', ...classifyQwenError(extractErrorMessage(event)) }]
  }

  const response = typeof event.response === 'string' ? event.response : state.lastAssistantText
  if (response.length > 0) state.lastAssistantText = response
  return [
    buildQwenUsage(event, state),
    { type: 'done', summary: state.lastAssistantText },
  ]
}

function buildQwenUsage(
  event: Record<string, unknown>,
  state: QwenTranslatorState,
): Extract<AgentEvent, { type: 'usage' }> {
  const stats = isRecord(event.stats) ? event.stats : {}
  const tokens = collectQwenTokens(stats)
  return {
    type: 'usage',
    sessionLevel: true,
    inputTokens: tokens.input,
    outputTokens: tokens.output,
    cachedTokens: tokens.cached,
    cacheCreationInputTokens: 0,
    ephemeral5mInputTokens: 0,
    ephemeral1hInputTokens: 0,
    reasoningOutputTokens: 0,
    model: state.model,
    sessionId: state.sessionId,
    serviceTier: 'qwen',
    costUsd: 0,
    durationMs: numberFrom(event.duration_ms) ?? Date.now() - state.startedAt,
    numTurns: 1,
  }
}

function collectQwenTokens(stats: Record<string, unknown>): { input: number; output: number; cached: number } {
  let input = numberFrom(stats.input_tokens) ?? numberFrom(stats.inputTokens) ?? 0
  let output = numberFrom(stats.output_tokens) ?? numberFrom(stats.outputTokens) ?? 0
  let cached = numberFrom(stats.cached_tokens) ?? numberFrom(stats.cachedTokens) ?? numberFrom(stats.cached) ?? 0

  if (input > 0 || output > 0 || cached > 0) return { input, output, cached }

  const models = isRecord(stats.models) ? stats.models : {}
  for (const modelStats of Object.values(models)) {
    if (!isRecord(modelStats)) continue
    const tokenRecord = isRecord(modelStats.tokens) ? modelStats.tokens : modelStats
    input += numberFrom(tokenRecord.input) ?? numberFrom(tokenRecord.input_tokens) ?? 0
    output += numberFrom(tokenRecord.output) ?? numberFrom(tokenRecord.output_tokens) ?? 0
    cached += numberFrom(tokenRecord.cached) ?? numberFrom(tokenRecord.cached_tokens) ?? 0
  }
  return { input, output, cached }
}

function extractPartialText(event: Record<string, unknown>): string | null {
  if (!isRecord(event.event)) return null
  if (event.event.type !== 'content_block_delta') return null
  const delta = isRecord(event.event.delta) ? event.event.delta : {}
  // Skip tool-input streaming deltas (type === 'input_json_delta' / partial_json)
  // — emitting raw JSON fragments as message text produces garbled output.
  if (delta.type === 'input_json_delta') return null
  const text = delta.text
  return typeof text === 'string' ? text : null
}

function extractMessageText(message: unknown): string | null {
  if (typeof message === 'string') return message
  if (!isRecord(message)) return null

  if (typeof message.text === 'string') return message.text
  if (typeof message.content === 'string') return message.content
  if (Array.isArray(message.content)) {
    const parts: string[] = []
    for (const part of message.content) {
      if (typeof part === 'string') {
        parts.push(part)
      } else if (isRecord(part) && typeof part.text === 'string') {
        parts.push(part.text)
      }
    }
    return parts.length > 0 ? parts.join('') : null
  }

  return null
}

function extractErrorMessage(event: Record<string, unknown>): string {
  if (typeof event.message === 'string') return event.message
  if (isRecord(event.error) && typeof event.error.message === 'string') return event.error.message
  if (typeof event.error === 'string') return event.error
  return 'qwen returned an error result'
}

function classifyQwenError(message: string): Omit<Extract<AgentEvent, { type: 'error' }>, 'type'> {
  const lower = message.toLowerCase()
  if (lower.includes('auth') || lower.includes('login') || lower.includes('unauthorized') || lower.includes('forbidden')) {
    return { kind: 'auth', message, retryable: false }
  }
  if (lower.includes('rate limit') || lower.includes('quota') || lower.includes('429') || lower.includes('capacity')) {
    return { kind: 'rate_limit', message, retryable: true, retryAfterMs: 60_000 }
  }
  if (lower.includes('context') && (lower.includes('overflow') || lower.includes('window'))) {
    return { kind: 'context_overflow', message, retryable: false }
  }
  if (lower.includes('model') && lower.includes('not found')) {
    return { kind: 'model_not_found', message, retryable: false }
  }
  return { kind: errorKindForMessage(lower), message, retryable: false }
}

function errorKindForMessage(lower: string): AgentErrorKind {
  if (lower.includes('timeout') || lower.includes('econnreset') || lower.includes('temporar')) return 'transient'
  return 'unknown'
}

function numberFrom(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

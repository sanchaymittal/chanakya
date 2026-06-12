import type {
  AgentAdapter,
  AgentAdapterStartArgs,
  AgentErrorKind,
  AgentEvent,
} from '../adapter.js'
import { HeadlessCliAgentAdapter, type HeadlessCliCommand } from './headless-cli.js'

const DEFAULT_CURSOR_MODELS = [
  'auto',
  'gpt-5',
] as const



export interface CursorTranslatorState {
  model: string
  sessionId?: string
  lastAssistantText: string
  startedAt: number
}

export function createCursorTranslatorState(model: string = DEFAULT_CURSOR_MODELS[0]): CursorTranslatorState {
  return {
    model,
    lastAssistantText: '',
    startedAt: Date.now(),
  }
}

export function buildCursorSpawnArgs(input: {
  intent: string
  model?: string
}): string[] {
  const args = [
    '-p',
    '--force',
    '--output-format',
    'stream-json',
  ]
  if (input.model && input.model !== 'auto') args.push('--model', input.model)
  args.push(input.intent)
  return args
}

type CursorEventListener = (event: Record<string, unknown>) => void
type CursorParseErrorListener = (line: string, err: Error) => void



export function translateCursorEvent(
  event: Record<string, unknown>,
  state: CursorTranslatorState,
): AgentEvent[] {
  if (typeof event.session_id === 'string') state.sessionId = event.session_id
  if (event.type === 'system' && typeof event.model === 'string' && state.model === 'auto') {
    state.model = event.model
  }

  switch (event.type) {
    case 'system':
    case 'user':
      return []
    case 'assistant':
      return translateAssistantEvent(event, state)
    case 'tool_call':
      return translateToolCallEvent(event)
    case 'result':
      return translateResultEvent(event, state)
    default:
      return []
  }
}

export class CursorAgentAdapter extends HeadlessCliAgentAdapter {
  constructor() {
    super({
      name: 'cursor',
      defaultModels: DEFAULT_CURSOR_MODELS,
      buildCommand(args): HeadlessCliCommand {
        return {
          command: 'cursor-agent',
          args: buildCursorSpawnArgs({ intent: args.intent, model: args.model }),
        }
      },
      createInitialState(args) {
        return createCursorTranslatorState(args.model ?? DEFAULT_CURSOR_MODELS[0])
      },
      parseLine(line, state) {
        const trimmed = line.trim()
        if (!trimmed) return null
        try {
          const parsed = JSON.parse(trimmed)
          if (typeof parsed.type === 'string') {
            return translateCursorEvent(parsed, state)
          }
        } catch (err) {
          return [{ type: 'thought', text: `cursor stream-json parse error: ${err instanceof Error ? err.message : String(err)}; line=${trimmed}` }]
        }
        return null
      },
      onClose(state, code, signal, stderrText) {
        if (code === 0) {
          return [
            buildCursorUsage({}, state),
            { type: 'done', summary: state.lastAssistantText },
          ]
        }
        const detail = stderrText.trim()
        const message = `cursor-agent exited with code ${code ?? 'unknown'}${detail ? `: ${detail}` : ''}`
        return [{ type: 'error', ...classifyCursorError(message) }]
      }
    })
  }
}

function translateAssistantEvent(
  event: Record<string, unknown>,
  state: CursorTranslatorState,
): AgentEvent[] {
  const text = extractMessageText(event.message)
  if (text === null || text.length === 0) return []
  state.lastAssistantText += text
  return [{ type: 'message', text }]
}

function translateToolCallEvent(event: Record<string, unknown>): AgentEvent[] {
  const callId = typeof event.call_id === 'string' ? event.call_id : 'cursor-tool-call'
  const tool = firstToolCall(event.tool_call)
  if (!tool) return []

  if (event.subtype === 'completed') {
    const payload = isRecord(tool.payload) ? tool.payload : {}
    const result = payload.result ?? {}
    return [{
      type: 'tool_result',
      callId,
      result,
      isError: isRecord(result) && 'error' in result,
    }]
  }

  const payload = isRecord(tool.payload) ? tool.payload : {}
  const args = isRecord(payload.args) ? payload.args : {}
  return [{
    type: 'tool_call',
    name: `cursor.${tool.name}`,
    args,
    callId,
  }]
}

function translateResultEvent(
  event: Record<string, unknown>,
  state: CursorTranslatorState,
): AgentEvent[] {
  const subtype = typeof event.subtype === 'string' ? event.subtype : 'success'
  if (subtype !== 'success' || event.is_error === true) {
    return [{ type: 'error', ...classifyCursorError(extractErrorMessage(event)) }]
  }

  const result = typeof event.result === 'string' ? event.result : state.lastAssistantText
  if (result.length > 0) state.lastAssistantText = result
  return [
    buildCursorUsage(event, state),
    { type: 'done', summary: state.lastAssistantText },
  ]
}

function buildCursorUsage(
  event: Record<string, unknown>,
  state: CursorTranslatorState,
): Extract<AgentEvent, { type: 'usage' }> {
  return {
    type: 'usage',
    sessionLevel: true,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    cacheCreationInputTokens: 0,
    ephemeral5mInputTokens: 0,
    ephemeral1hInputTokens: 0,
    reasoningOutputTokens: 0,
    model: state.model,
    sessionId: state.sessionId,
    serviceTier: 'cursor',
    costUsd: 0,
    durationMs: numberFrom(event.duration_ms) ?? Date.now() - state.startedAt,
    durationApiMs: numberFrom(event.duration_api_ms),
    numTurns: 1,
  }
}

function firstToolCall(value: unknown): { name: string; payload: unknown } | null {
  if (!isRecord(value)) return null
  const entry = Object.entries(value)[0]
  if (!entry) return null
  return { name: entry[0], payload: entry[1] }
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
  if (typeof event.error === 'string') return event.error
  if (isRecord(event.error) && typeof event.error.message === 'string') return event.error.message
  if (typeof event.result === 'string') return event.result
  return 'cursor-agent returned an error result'
}

function classifyCursorError(message: string): Omit<Extract<AgentEvent, { type: 'error' }>, 'type'> {
  const lower = message.toLowerCase()
  if (lower.includes('auth') || lower.includes('api key') || lower.includes('login') || lower.includes('unauthorized')) {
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

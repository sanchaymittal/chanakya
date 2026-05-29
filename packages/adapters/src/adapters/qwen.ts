import { spawn, type SpawnOptions } from 'node:child_process'
import type { Readable } from 'node:stream'
import type {
  AgentAdapter,
  AgentAdapterStartArgs,
  AgentErrorKind,
  AgentEvent,
} from '../adapter.js'

const DEFAULT_QWEN_MODELS = [
  'qwen3-coder-plus',
  'qwen3.6-plus',
] as const

interface QwenChild {
  stdout: Readable
  stderr: Readable
  killed: boolean
  kill(signal?: NodeJS.Signals | string): boolean
  on(event: 'spawn', listener: () => void): this
  on(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this
  on(event: 'error', listener: (err: Error) => void): this
}

class AsyncQueue<T> implements AsyncIterable<T>, AsyncIterator<T> {
  private values: T[] = []
  private resolvers: Array<(result: IteratorResult<T>) => void> = []
  private ended = false

  push(value: T): void {
    if (this.ended) return
    const resolve = this.resolvers.shift()
    if (resolve) {
      resolve({ value, done: false })
      return
    }
    this.values.push(value)
  }

  end(): void {
    if (this.ended) return
    this.ended = true
    for (const resolve of this.resolvers) {
      resolve({ value: undefined as T, done: true })
    }
    this.resolvers = []
  }

  async next(): Promise<IteratorResult<T>> {
    if (this.values.length > 0) {
      return { value: this.values.shift() as T, done: false }
    }
    if (this.ended) {
      return { value: undefined as T, done: true }
    }
    return await new Promise<IteratorResult<T>>((resolve) => {
      this.resolvers.push(resolve)
    })
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return this
  }
}

type QwenEventListener = (event: Record<string, unknown>) => void
type QwenParseErrorListener = (line: string, err: Error) => void

export class QwenStreamJsonParser {
  private residual = ''
  private ended = false

  constructor(
    private readonly onEvent: QwenEventListener,
    private readonly onParseError: QwenParseErrorListener = () => {},
  ) {}

  feed(chunk: Buffer | string): void {
    if (this.ended) return
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    const lines = (this.residual + text).split('\n')
    this.residual = lines.pop() ?? ''
    for (const line of lines) this.consumeLine(line)
  }

  end(): void {
    if (this.ended) return
    this.ended = true
    if (this.residual.length > 0) {
      this.consumeLine(this.residual)
      this.residual = ''
    }
  }

  private consumeLine(line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch (err) {
      this.onParseError(trimmed, err instanceof Error ? err : new Error(String(err)))
      return
    }
    if (!isRecord(parsed) || typeof parsed.type !== 'string') {
      this.onParseError(trimmed, new Error('event missing string `type` field'))
      return
    }
    this.onEvent(parsed)
  }
}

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

export class QwenAgentAdapter implements AgentAdapter {
  readonly name = 'qwen' as const

  _spawn: (cmd: string, args: string[], opts: SpawnOptions) => QwenChild =
    (cmd, args, opts) => spawn(cmd, args, opts) as unknown as QwenChild

  private child: QwenChild | null = null

  supportedModels(): readonly string[] {
    return DEFAULT_QWEN_MODELS
  }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    yield { type: 'agent_init_started' }

    const intent = args.intent?.trim() ?? ''
    if (!intent) {
      yield { type: 'error', kind: 'unknown', message: 'intent must be a non-empty string', retryable: false }
      return
    }

    const model = args.model ?? DEFAULT_QWEN_MODELS[0]
    const state = createQwenTranslatorState(model)
    const queue = new AsyncQueue<AgentEvent>()
    let stderrText = ''
    let terminalEmitted = false
    let cancelRequested = false

    const emitEvents = (events: AgentEvent[]): void => {
      if (terminalEmitted) return
      for (const event of events) {
        queue.push(event)
        if (event.type === 'done' || event.type === 'error') {
          terminalEmitted = true
          queue.end()
          return
        }
      }
    }

    let child: QwenChild
    try {
      child = this._spawn('qwen', buildQwenSpawnArgs({ intent: args.intent, model: args.model }), {
        cwd: args.cwd,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      this.child = child
    } catch (err) {
      yield { type: 'agent_init_failed', reason: err instanceof Error ? err.message : String(err) }
      return
    }

    const parser = new QwenStreamJsonParser(
      (event) => emitEvents(translateQwenEvent(event, state)),
      (line, err) => {
        queue.push({ type: 'thought', text: `qwen stream-json parse error: ${err.message}; line=${line}` })
      },
    )

    const abort = (): void => {
      cancelRequested = true
      if (!child.killed) child.kill('SIGTERM')
    }

    if (args.signal?.aborted) {
      abort()
    } else {
      args.signal?.addEventListener('abort', abort, { once: true })
    }

    child.stdout.on('data', (chunk: Buffer | string) => parser.feed(chunk))
    child.stderr.on('data', (chunk: Buffer | string) => {
      stderrText += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    })
    child.on('spawn', () => queue.push({ type: 'agent_init_ok' }))
    child.on('error', (err) => emitEvents([{ type: 'error', ...classifyQwenError(err.message) }]))
    child.on('close', (code, signal) => {
      parser.end()
      if (terminalEmitted) return

      if (cancelRequested || signal !== null) {
        emitEvents([{ type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }])
        return
      }

      if (code === 0) {
        emitEvents([
          buildQwenUsage({}, state),
          { type: 'done', summary: state.lastAssistantText },
        ])
        return
      }

      const detail = stderrText.trim()
      const message = `qwen exited with code ${code ?? 'unknown'}${detail ? `: ${detail}` : ''}`
      emitEvents([{ type: 'error', ...classifyQwenError(message) }])
    })

    try {
      for await (const event of queue) {
        yield event
      }
    } finally {
      args.signal?.removeEventListener('abort', abort)
      if (this.child === child) this.child = null
    }
  }

  async cancel(): Promise<void> {
    if (this.child && !this.child.killed) this.child.kill('SIGTERM')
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
  if (state.sawPartial && text === state.partialText) return []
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
  const text = delta.text ?? delta.partial_json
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

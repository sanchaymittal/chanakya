import { spawn, type SpawnOptions } from 'node:child_process'
import type { Readable } from 'node:stream'
import type {
  AgentAdapter,
  AgentAdapterStartArgs,
  AgentErrorKind,
  AgentEvent,
} from '../adapter.js'

const DEFAULT_CURSOR_MODELS = [
  'auto',
  'gpt-5',
] as const

interface CursorChild {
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
    if (this.values.length > 0) return { value: this.values.shift() as T, done: false }
    if (this.ended) return { value: undefined as T, done: true }
    return await new Promise<IteratorResult<T>>((resolve) => {
      this.resolvers.push(resolve)
    })
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return this
  }
}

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

export class CursorStreamJsonParser {
  private residual = ''
  private ended = false

  constructor(
    private readonly onEvent: CursorEventListener,
    private readonly onParseError: CursorParseErrorListener = () => {},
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

export class CursorAgentAdapter implements AgentAdapter {
  readonly name = 'cursor' as const

  _spawn: (cmd: string, args: string[], opts: SpawnOptions) => CursorChild =
    (cmd, args, opts) => spawn(cmd, args, opts) as unknown as CursorChild

  private child: CursorChild | null = null

  supportedModels(): readonly string[] {
    return DEFAULT_CURSOR_MODELS
  }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    yield { type: 'agent_init_started' }

    const intent = args.intent?.trim() ?? ''
    if (!intent) {
      yield { type: 'error', kind: 'unknown', message: 'intent must be a non-empty string', retryable: false }
      return
    }

    const state = createCursorTranslatorState(args.model ?? DEFAULT_CURSOR_MODELS[0])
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

    let child: CursorChild
    try {
      child = this._spawn('cursor-agent', buildCursorSpawnArgs({ intent: args.intent, model: args.model }), {
        cwd: args.cwd,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      this.child = child
    } catch (err) {
      yield { type: 'agent_init_failed', reason: err instanceof Error ? err.message : String(err) }
      return
    }

    const parser = new CursorStreamJsonParser(
      (event) => emitEvents(translateCursorEvent(event, state)),
      (line, err) => {
        queue.push({ type: 'thought', text: `cursor stream-json parse error: ${err.message}; line=${line}` })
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
    child.on('error', (err) => emitEvents([{ type: 'error', ...classifyCursorError(err.message) }]))
    child.on('close', (code, signal) => {
      parser.end()
      if (terminalEmitted) return
      if (cancelRequested || signal !== null) {
        emitEvents([{ type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }])
        return
      }
      if (code === 0) {
        emitEvents([
          buildCursorUsage({}, state),
          { type: 'done', summary: state.lastAssistantText },
        ])
        return
      }
      const detail = stderrText.trim()
      const message = `cursor-agent exited with code ${code ?? 'unknown'}${detail ? `: ${detail}` : ''}`
      emitEvents([{ type: 'error', ...classifyCursorError(message) }])
    })

    try {
      for await (const event of queue) yield event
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
  if (lower.includes('model') && lower.includes('not')) {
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

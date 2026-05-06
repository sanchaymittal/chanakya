/**
 * Gemini CLI adapter — wraps the installed `gemini` binary in
 * `--output-format stream-json` mode and translates each line-delimited event
 * into cnk's canonical AgentEvent surface.
 */

import { spawn, type ChildProcessByStdio } from 'node:child_process'
import type { Readable } from 'node:stream'
import type {
  AgentAdapter,
  AgentAdapterStartArgs,
  AgentErrorKind,
  AgentEvent,
} from '../adapter.js'

const DEFAULT_MODELS = [
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-3.1-pro-preview',
  'gemini-3.1-flash',
] as const

type GeminiChildProcess = ChildProcessByStdio<null, Readable, Readable>

type GeminiStreamJsonEvent =
  | GeminiInitEvent
  | GeminiMessageEvent
  | GeminiToolUseEvent
  | GeminiToolResultEvent
  | GeminiErrorEvent
  | GeminiResultEvent

interface GeminiInitEvent {
  type: 'INIT'
  sessionId: string
  [key: string]: unknown
}

interface GeminiMessageEvent {
  type: 'MESSAGE'
  role: 'user' | 'assistant' | 'system'
  content: string
}

interface GeminiToolUseEvent {
  type: 'TOOL_USE'
  toolName: string
  toolId: string
  parameters: Record<string, unknown>
}

interface GeminiToolResultEvent {
  type: 'TOOL_RESULT'
  toolId: string
  status: string
  output: unknown
}

interface GeminiErrorEvent {
  type: 'ERROR'
  severity: string
  message: string
  code?: string
}

interface GeminiResultEvent {
  type: 'RESULT'
  status: string
  summary?: string
  result?: string
  stats?: {
    inputTokens?: number
    outputTokens?: number
    cachedTokens?: number
    totalTokens?: number
  }
}

type GeminiEventListener = (event: GeminiStreamJsonEvent) => void
type GeminiParseErrorListener = (line: string, err: Error) => void

class GeminiStreamJsonParser {
  private _residual = ''
  private _ended = false

  constructor(
    private readonly _onEvent: GeminiEventListener,
    private readonly _onParseError: GeminiParseErrorListener = () => {},
  ) {}

  feed(chunk: Buffer | string): void {
    if (this._ended) return
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    const combined = this._residual + text
    const lines = combined.split('\n')
    this._residual = lines.pop() ?? ''
    for (const line of lines) {
      this._consumeLine(line)
    }
  }

  end(): void {
    if (this._ended) return
    this._ended = true
    if (this._residual.length > 0) {
      this._consumeLine(this._residual)
      this._residual = ''
    }
  }

  private _consumeLine(line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return

    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch (err: unknown) {
      const braceIdx = trimmed.indexOf('{')
      if (braceIdx > 0) {
        const tail = trimmed.slice(braceIdx)
        try {
          parsed = JSON.parse(tail)
        } catch {
          this._onParseError(trimmed, toError(err))
          return
        }
      } else {
        this._onParseError(trimmed, toError(err))
        return
      }
    }

    if (!isRecord(parsed) || typeof parsed.type !== 'string') {
      this._onParseError(trimmed, new Error('event missing string `type` field'))
      return
    }

    this._onEvent(parsed as GeminiStreamJsonEvent)
  }
}

class AsyncQueue<T> implements AsyncIterable<T>, AsyncIterator<T> {
  private _values: T[] = []
  private _resolvers: Array<(result: IteratorResult<T>) => void> = []
  private _ended = false

  push(value: T): void {
    if (this._ended) return
    const resolve = this._resolvers.shift()
    if (resolve) {
      resolve({ value, done: false })
      return
    }
    this._values.push(value)
  }

  end(): void {
    if (this._ended) return
    this._ended = true
    for (const resolve of this._resolvers) {
      resolve({ value: undefined as T, done: true })
    }
    this._resolvers = []
  }

  async next(): Promise<IteratorResult<T>> {
    if (this._values.length > 0) {
      const value = this._values.shift() as T
      return { value, done: false }
    }
    if (this._ended) {
      return { value: undefined as T, done: true }
    }
    return await new Promise<IteratorResult<T>>((resolve) => {
      this._resolvers.push(resolve)
    })
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return this
  }
}

export class GeminiAgentAdapter implements AgentAdapter {
  readonly name = 'gemini' as const

  private _abort: AbortController | null = null
  private _child: GeminiChildProcess | null = null

  supportedModels(): readonly string[] {
    return DEFAULT_MODELS
  }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    this._abort = new AbortController()
    const ac = this._abort
    args.signal?.addEventListener('abort', () => ac.abort(), { once: true })

    yield { type: 'agent_init_started' }

    const spawnArgs = ['--output-format', 'stream-json']
    if (args.model) {
      spawnArgs.push('--model', args.model)
    }
    spawnArgs.push('-p', args.intent)

    let child: GeminiChildProcess
    try {
      child = spawn('gemini', spawnArgs, {
        cwd: args.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      this._child = child
    } catch (err: unknown) {
      yield {
        type: 'agent_init_failed',
        reason: toErrorMessage(err),
      }
      return
    }

    const abortChild = () => {
      if (child.killed) return
      child.kill('SIGTERM')
    }
    ac.signal.addEventListener('abort', abortChild, { once: true })

    try {
      await waitForChildSpawn(child)
      yield { type: 'agent_init_ok' }
    } catch (err: unknown) {
      this._child = null
      yield {
        type: 'agent_init_failed',
        reason: toErrorMessage(err),
      }
      return
    }

    const queue = new AsyncQueue<AgentEvent>()
    const stderrChunks: string[] = []
    let terminalQueued = false
    let sawResult = false

    const emitError = (
      message: string,
      raw: Record<string, unknown> = {},
    ): void => {
      if (terminalQueued) return
      terminalQueued = true
      queue.push(buildErrorEvent(message, raw))
      queue.end()
    }

    const parser = new GeminiStreamJsonParser(
      (raw) => {
        if (terminalQueued) return
        const translated = translateGeminiEvent(raw)
        for (const evt of translated) {
          if (evt.type === 'done') {
            sawResult = true
            terminalQueued = true
          } else if (evt.type === 'error') {
            terminalQueued = true
          }
          queue.push(evt)
        }
        if (terminalQueued) {
          queue.end()
        }
      },
      (line, err) => {
        emitError(`failed to parse gemini stream-json output: ${err.message}`, {
          message: line,
        })
        abortChild()
      },
    )

    child.stdout.on('data', (chunk: Buffer | string) => {
      if (terminalQueued) return
      parser.feed(chunk)
    })

    child.stdout.on('end', () => {
      parser.end()
    })

    child.stdout.on('error', (err: Error) => {
      emitError(`gemini stdout error: ${err.message}`)
      abortChild()
    })

    child.stderr.on('data', (chunk: Buffer | string) => {
      if (terminalQueued) return
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      if (!text.trim()) return
      stderrChunks.push(text)
      emitError(text.trim(), { message: text })
      abortChild()
    })

    child.stderr.on('error', (err: Error) => {
      emitError(`gemini stderr error: ${err.message}`)
      abortChild()
    })

    child.on('error', (err: Error) => {
      emitError(toErrorMessage(err))
    })

    void waitForChildClose(child)
      .then(({ code, signal }) => {
        parser.end()
        this._child = null
        if (terminalQueued) {
          queue.end()
          return
        }
        if (ac.signal.aborted) {
          emitError('cancelled')
          return
        }
        if (code !== 0) {
          const message =
            stderrChunks.join('').trim() ||
            `gemini exited with code ${String(code)}${signal ? ` (signal ${signal})` : ''}`
          emitError(message)
          return
        }
        if (!sawResult) {
          terminalQueued = true
          queue.push({ type: 'done', summary: '' })
          queue.end()
          return
        }
        queue.end()
      })
      .catch((err: unknown) => {
        this._child = null
        emitError(toErrorMessage(err))
      })
      .finally(() => {
        ac.signal.removeEventListener('abort', abortChild)
      })

    for await (const evt of queue) {
      yield evt
      if (evt.type === 'done' || evt.type === 'error') return
    }
  }

  async cancel(): Promise<void> {
    this._abort?.abort()
    if (this._child && !this._child.killed) {
      this._child.kill('SIGTERM')
    }
  }
}

/**
 * Translate one Gemini stream-json event into zero or more cnk AgentEvents.
 * Exported for unit tests.
 */
export function translateGeminiEvent(raw: unknown): AgentEvent[] {
  if (!isRecord(raw) || typeof raw.type !== 'string') return []

  switch (raw.type) {
    case 'INIT':
      return []

    case 'MESSAGE': {
      const text = typeof raw.content === 'string' ? raw.content : ''
      if (!text) return []
      return [
        raw.role === 'assistant'
          ? { type: 'message', text }
          : { type: 'thought', text },
      ]
    }

    case 'TOOL_USE': {
      const name = typeof raw.toolName === 'string' ? raw.toolName : ''
      const callId = typeof raw.toolId === 'string' ? raw.toolId : ''
      if (!name || !callId) return []
      return [
        {
          type: 'tool_call',
          name,
          args: isRecord(raw.parameters) ? raw.parameters : {},
          callId,
        },
      ]
    }

    case 'TOOL_RESULT': {
      const callId = typeof raw.toolId === 'string' ? raw.toolId : ''
      if (!callId) return []
      return [
        {
          type: 'tool_result',
          callId,
          result: {
            status: typeof raw.status === 'string' ? raw.status : '',
            output: raw.output,
          },
        },
      ]
    }

    case 'ERROR': {
      const message = typeof raw.message === 'string' ? raw.message : 'gemini error'
      return [buildErrorEvent(message, raw)]
    }

    case 'RESULT': {
      const stats = isRecord(raw.stats) ? raw.stats : {}
      const summary =
        typeof raw.summary === 'string'
          ? raw.summary
          : typeof raw.result === 'string'
            ? raw.result
            : typeof raw.status === 'string' && raw.status !== 'success'
              ? `status=${raw.status}`
              : ''
      return [
        {
          type: 'usage',
          inputTokens: toTokenCount(stats.inputTokens),
          outputTokens: toTokenCount(stats.outputTokens),
          cachedTokens: toTokenCount(stats.cachedTokens),
        },
        { type: 'done', summary },
      ]
    }

    default:
      return []
  }
}

function waitForChildSpawn(child: GeminiChildProcess): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onSpawn = () => {
      cleanup()
      resolve()
    }
    const onError = (err: Error) => {
      cleanup()
      reject(err)
    }
    const cleanup = () => {
      child.off('spawn', onSpawn)
      child.off('error', onError)
    }
    child.once('spawn', onSpawn)
    child.once('error', onError)
  })
}

function waitForChildClose(
  child: GeminiChildProcess,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve) => {
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
}

function classifyGeminiError(
  raw: Record<string, unknown>,
  message: string,
): { kind: AgentErrorKind; retryable: boolean; retryAfterMs?: number } {
  const code = typeof raw.code === 'string' ? raw.code.toLowerCase() : ''
  const normalizedMessage = message.toLowerCase()

  if (
    code.includes('rate') ||
    code.includes('quota') ||
    code.includes('resource_exhausted') ||
    normalizedMessage.includes('rate limit') ||
    normalizedMessage.includes('quota')
  ) {
    return { kind: 'rate_limit', retryable: true, retryAfterMs: 60_000 }
  }

  if (
    code.includes('auth') ||
    code.includes('permission') ||
    code.includes('unauth') ||
    normalizedMessage.includes('authentication') ||
    normalizedMessage.includes('unauthorized') ||
    normalizedMessage.includes('permission denied')
  ) {
    return { kind: 'auth', retryable: false }
  }

  return { kind: 'unknown', retryable: false }
}

function buildErrorEvent(
  message: string,
  raw: Record<string, unknown> = {},
): Extract<AgentEvent, { type: 'error' }> {
  const classified = classifyGeminiError(raw, message)
  if (classified.retryAfterMs !== undefined) {
    return {
      type: 'error',
      kind: classified.kind,
      message,
      retryable: classified.retryable,
      retryAfterMs: classified.retryAfterMs,
    }
  }
  return {
    type: 'error',
    kind: classified.kind,
    message,
    retryable: classified.retryable,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function toTokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err))
}

function toErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

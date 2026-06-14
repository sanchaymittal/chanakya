import { spawn, type SpawnOptions } from 'node:child_process'
import type { Readable } from 'node:stream'
import type {
  AgentAdapter,
  AgentAdapterStartArgs,
  AgentErrorKind,
  AgentEvent,
} from '../adapter.js'

export interface HeadlessCliCommand {
  command: string
  args: string[]
  env?: NodeJS.ProcessEnv
}

export interface HeadlessCliAdapterConfig {
  name: string
  defaultModels: readonly string[]
  buildCommand(args: AgentAdapterStartArgs): HeadlessCliCommand
  createInitialState?(args: AgentAdapterStartArgs): any
  parseLine?(line: string, state: any): AgentEvent[] | null
  classifyZeroExitOutput?(
    stdoutText: string,
    state: any,
  ): Omit<Extract<AgentEvent, { type: 'error' }>, 'type'> | null
  onClose?(state: any, code: number | null, signal: NodeJS.Signals | null, stderrText: string): AgentEvent[] | null
}

interface HeadlessCliChild {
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

export class HeadlessCliAgentAdapter implements AgentAdapter {
  readonly name: string

  /**
   * Injectable spawn wrapper used primarily for unit testing.
   * Prefixed with an underscore to denote that it is an internal test-hook
   * and should not be used as part of the public API.
   */
  _spawn: (cmd: string, args: string[], opts: SpawnOptions) => HeadlessCliChild =
    (cmd, args, opts) => spawn(cmd, args, opts) as unknown as HeadlessCliChild

  private child: HeadlessCliChild | null = null

  constructor(private readonly config: HeadlessCliAdapterConfig) {
    this.name = config.name
  }

  supportedModels(): readonly string[] {
    return this.config.defaultModels
  }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    yield { type: 'agent_init_started' }

    const intent = args.intent?.trim() ?? ''
    if (!intent) {
      yield {
        type: 'error',
        kind: 'unknown',
        message: 'intent must be a non-empty string',
        retryable: false,
      }
      return
    }

    const startedAt = Date.now()
    const queue = new AsyncQueue<AgentEvent>()
    const stdoutLines: string[] = []
    let stdoutResidual = ''
    let stderrText = ''
    let terminalEmitted = false
    let cancelRequested = false

    const state = this.config.createInitialState ? this.config.createInitialState(args) : undefined

    const flushStdoutLine = (line: string): void => {
      const text = line.endsWith('\r') ? line.slice(0, -1) : line
      if (text.length === 0) return
      if (this.config.parseLine) {
        const events = this.config.parseLine(text, state)
        if (events) {
          for (const ev of events) {
            queue.push(ev)
            if (ev.type === 'done' || ev.type === 'error') {
              terminalEmitted = true
              queue.end()
            }
          }
        }
      } else {
        stdoutLines.push(text)
        queue.push({ type: 'message', text })
      }
    }

    const feedStdout = (chunk: Buffer | string): void => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      const parts = (stdoutResidual + text).split('\n')
      stdoutResidual = parts.pop() ?? ''
      for (const part of parts) flushStdoutLine(part)
    }

    const finish = (terminal: AgentEvent): void => {
      // H-guard: parseLine may set terminalEmitted before close fires; this prevents duplicate terminal emit.
      if (terminalEmitted) return
      terminalEmitted = true
      if (stdoutResidual.length > 0) {
        flushStdoutLine(stdoutResidual)
        stdoutResidual = ''
      }
      const finalTerminal = terminal.type === 'done'
        ? { ...terminal, summary: stdoutLines.join('\n') }
        : terminal
      queue.push(buildSyntheticUsage({
        adapterName: this.name,
        model: args.model ?? this.config.defaultModels[0],
        startedAt,
      }))
      queue.push(finalTerminal)
      queue.end()
    }

    let command: HeadlessCliCommand
    try {
      command = this.config.buildCommand(args)
    } catch (err) {
      yield {
        type: 'agent_init_failed',
        reason: err instanceof Error ? err.message : String(err),
      }
      return
    }

    let child: HeadlessCliChild
    try {
      child = this._spawn(command.command, command.args, {
        cwd: args.cwd,
        env: command.env ?? process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      this.child = child
    } catch (err) {
      yield {
        type: 'agent_init_failed',
        reason: err instanceof Error ? err.message : String(err),
      }
      return
    }

    const abort = (): void => {
      cancelRequested = true
      if (!child.killed) child.kill('SIGTERM')
    }

    if (args.signal?.aborted) {
      abort()
    } else {
      args.signal?.addEventListener('abort', abort, { once: true })
    }

    child.stdout.on('data', feedStdout)
    child.stderr.on('data', (chunk: Buffer | string) => {
      stderrText += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    })
    child.on('spawn', () => queue.push({ type: 'agent_init_ok' }))
    child.on('error', (err) => {
      finish({
        type: 'error',
        ...classifyHeadlessCliError(err.message),
      })
    })
    child.on('close', (code, signal) => {
      if (stdoutResidual.length > 0) {
        flushStdoutLine(stdoutResidual)
        stdoutResidual = ''
      }
      if (terminalEmitted) {
        queue.end()
        return
      }

      if (cancelRequested || signal !== null) {
        finish({ type: 'error', kind: 'unknown', message: 'cancelled', retryable: false })
        return
      }

      if (this.config.onClose) {
        terminalEmitted = true
        const events = this.config.onClose(state, code, signal, stderrText)
        if (events) {
          for (const ev of events) {
            queue.push(ev)
          }
        }
        queue.end()
        return
      }

      if (code === 0) {
        const stdoutText = stdoutLines.join('\n')
        const zeroExitError = this.config.classifyZeroExitOutput?.(stdoutText, state)
        if (zeroExitError) {
          finish({ type: 'error', ...zeroExitError })
          return
        }
        finish({ type: 'done', summary: stdoutLines.join('\n') })
        return
      }
      const detail = stderrText.trim()
      const message = `${this.name} exited with code ${code ?? 'unknown'}${detail ? `: ${detail}` : ''}`
      finish({
        type: 'error',
        ...classifyHeadlessCliError(message),
      })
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
    if (this.child && !this.child.killed) {
      this.child.kill('SIGTERM')
    }
  }
}

function buildSyntheticUsage(input: {
  adapterName: string
  model?: string
  startedAt: number
}): Extract<AgentEvent, { type: 'usage' }> {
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
    model: input.model,
    serviceTier: input.adapterName,
    costUsd: 0,
    durationMs: Date.now() - input.startedAt,
    numTurns: 1,
  }
}

function classifyHeadlessCliError(message: string): Omit<Extract<AgentEvent, { type: 'error' }>, 'type'> {
  const lower = message.toLowerCase()
  if (
    lower.includes('auth') ||
    lower.includes('login') ||
    lower.includes('sign in') ||
    lower.includes('unauthorized') ||
    lower.includes('forbidden')
  ) {
    return { kind: 'auth', message, retryable: false }
  }
  if (lower.includes('rate limit') || lower.includes('quota') || lower.includes('429')) {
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
  if (lower.includes('timeout') || lower.includes('econnreset') || lower.includes('temporar')) {
    return 'transient'
  }
  return 'unknown'
}

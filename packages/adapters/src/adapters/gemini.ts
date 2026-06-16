/**
 * Gemini CLI adapter — wraps the installed `gemini` binary in
 * `--output-format stream-json` mode and translates each line-delimited event
 * into cnk's canonical AgentEvent surface.
 */

import { spawn, type ChildProcessByStdio } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { Readable } from 'node:stream'
import type {
  AgentAdapter,
  AgentAdapterStartArgs,
  AgentErrorKind,
  AgentEvent,
} from '../adapter.js'
import type { AppliedSpec, SubagentSpec } from '../spec.js'

const DEFAULT_MODELS = [
  'gemini-3.5-flash',
  'gemini-3.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
] as const

export interface GeminiAdapterOptions {
  /**
   * Run Gemini CLI with a CNK-managed HOME that symlinks auth files but disables
   * Gemini skills/extensions/MCP. This cuts harness prompt overhead while still
   * using provider-native auth. Default: true.
   */
  isolatedHome?: boolean
  isolatedHomeDir?: string
}

// When intent goes via stdin, the child has a writable stdin pipe; otherwise null.
type GeminiChildProcess =
  | ChildProcessByStdio<null, Readable, Readable>
  | ChildProcessByStdio<import('node:stream').Writable, Readable, Readable>

// Real gemini --output-format stream-json emits lowercase `type` strings and
// snake_case keys. Verified empirically against gemini 0.38.1 on 2026-05-06.

type GeminiStreamJsonEvent =
  | GeminiInitEvent
  | GeminiMessageEvent
  | GeminiToolUseEvent
  | GeminiToolResultEvent
  | GeminiResultEvent

interface GeminiInitEvent {
  type: 'init'
  session_id: string
  model?: string
  timestamp?: string
}

interface GeminiMessageEvent {
  type: 'message'
  role: 'user' | 'assistant' | 'system'
  content: string
  delta?: boolean
  timestamp?: string
}

interface GeminiToolUseEvent {
  type: 'tool_use'
  tool_name: string
  tool_id: string
  parameters: Record<string, unknown>
  timestamp?: string
}

interface GeminiToolResultEvent {
  type: 'tool_result'
  tool_id: string
  status: 'success' | 'error' | string
  output?: unknown
  error?: { type?: string; message?: string }
  timestamp?: string
}

interface GeminiResultEvent {
  type: 'result'
  status: string
  error?: unknown
  stats?: {
    total_tokens?: number
    input_tokens?: number
    output_tokens?: number
    cached?: number
    input?: number
    duration_ms?: number
    tool_calls?: number
    models?: Record<
      string,
      {
        total_tokens?: number
        input_tokens?: number
        output_tokens?: number
        cached?: number
        input?: number
      }
    >
  }
  timestamp?: string
}

/**
 * Internal translator state. Carried across translate() calls within one
 * session so init metadata + assistant text accumulator are visible to the
 * terminal `result` event handler.
 */
export interface TranslatorState {
  sessionId?: string
  modelFromInit?: string
  lastAssistantText: string
}

export type GeminiResultStats = NonNullable<GeminiResultEvent['stats']>

const KNOWN_GEMINI_EVENT_TYPES = new Set([
  'init',
  'message',
  'tool_use',
  'tool_result',
  'result',
])

type GeminiEventListener = (event: GeminiStreamJsonEvent) => void
type GeminiParseErrorListener = (line: string, err: Error) => void

export class GeminiStreamJsonParser {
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

    if (!KNOWN_GEMINI_EVENT_TYPES.has(parsed.type)) {
      this._onParseError(
        trimmed,
        new Error(`unknown event type: ${parsed.type}`),
      )
      return
    }

    this._onEvent(parsed as unknown as GeminiStreamJsonEvent)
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

const INTENT_STDIN_THRESHOLD = 32 * 1024 // 32 KB

/**
 * Prepend the project contract (AGENTS.md/CLAUDE.md) to the intent, mirroring
 * claude.ts's agent-prompt prepend. gemini has no native subagent/persona
 * mechanism (unlike claude's `agents` option), so the contract can only reach
 * the model via the prompt text itself — fidelity is 'prompt-prepend', not
 * 'native-inject'. Returns the intent unchanged when no contractText is set.
 */
export function applyGeminiProjectContext(intent: string, spec: SubagentSpec | undefined): string {
  if (!spec?.projectContext?.contractText) return intent
  return `# Project contract (AGENTS.md)\n${spec.projectContext.contractText}\n\n${intent}`
}

/**
 * Pure fidelity report for the gemini adapter. gemini-cli has no persona,
 * skills, or confinement surface — only the project contract (prompt-prepend)
 * and costBudget.model map onto the CLI's actual capabilities.
 */
export function buildGeminiAppliedSpec(spec: SubagentSpec | undefined): AppliedSpec {
  const persona = spec?.persona ?? 'worker'
  const hasContext = Boolean(spec?.projectContext?.contractText)
  const confMode = spec?.confinement?.mode ?? 'unconfined'
  const unsupported: string[] = []

  if (spec?.persona) unsupported.push('persona')
  if (spec?.skills?.preload && spec.skills.preload.length > 0) unsupported.push('skills')
  if (confMode !== 'unconfined') unsupported.push('confinement')
  if (spec?.costBudget?.effort) unsupported.push('costBudget.effort')
  if (spec?.costBudget?.maxTurns !== undefined) unsupported.push('costBudget.maxTurns')
  if (spec?.costBudget?.ephemeral) unsupported.push('costBudget.ephemeral')
  if (spec?.costBudget?.maxConcurrency !== undefined) unsupported.push('costBudget.maxConcurrency')
  if (spec?.costBudget?.maxDepth !== undefined) unsupported.push('costBudget.maxDepth')

  const ceiling = Math.max(0, 0.4 - unsupported.length * 0.05)

  return {
    persona: { requested: spec?.persona, appliedAs: persona, fidelity: 'prompt-only' },
    projectContext: {
      method: hasContext ? 'prompt-prepend' : 'none',
      globalMemorySuppressed: false,
    },
    skills: { preloaded: [], method: 'unsupported' },
    confinement: { mode: confMode, enforcedBy: 'none' },
    costBudget: { model: spec?.costBudget?.model, effort: spec?.costBudget?.effort, ephemeral: false },
    ceiling,
    unsupported,
  }
}

/**
 * Build the gemini spawn argument list and determine whether intent should be
 * delivered via stdin (returns non-null stdinData) or via -p flag (null).
 *
 * Intent is routed via stdin when:
 *   - It starts with `-` (would be ambiguous as a flag value in some parsers)
 *   - It exceeds INTENT_STDIN_THRESHOLD (avoids OS ENAMETOOLONG / arg-list limit)
 *
 * Exported for unit tests.
 */
export function buildSpawnArgs(opts: {
  intent: string
  model: string | undefined
}): { spawnArgs: string[]; stdinData: string | null } {
  const { intent, model } = opts
  // gemini-cli yargs no longer greedy-consumes barewords after --allowed-tools;
  // space-separated form leaks names into positional [query..] → collides with -p.
  // Repeat the flag per tool — yargs .array() accumulates across repeats.
  const spawnArgs = [
    '--output-format', 'stream-json',
    '--yolo',
    '--allowed-tools', 'read_file',
    '--allowed-tools', 'write_file',
    '--allowed-tools', 'glob',
    '--allowed-tools', 'grep_search',
    '--allowed-tools', 'replace',
    '--allowed-tools', 'run_shell_command',
  ]
  if (model) {
    spawnArgs.push('--model', model)
  }

  const useStdin = intent.startsWith('-') || intent.length > INTENT_STDIN_THRESHOLD
  if (useStdin) {
    // Pass empty -p so gemini runs non-interactively; intent arrives via stdin.
    spawnArgs.push('-p', '')
    return { spawnArgs, stdinData: intent }
  }

  spawnArgs.push('-p', intent)
  return { spawnArgs, stdinData: null }
}

const GEMINI_AUTH_FILES = [
  'oauth_creds.json',
  'google_accounts.json',
  'installation_id',
  'trustedFolders.json',
] as const

export function prepareGeminiChildEnv(
  opts: GeminiAdapterOptions = {},
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  if (opts.isolatedHome === false) return baseEnv

  const realHome = os.homedir()
  const realGeminiDir = path.join(realHome, '.gemini')
  const isolatedHome = opts.isolatedHomeDir ?? path.join(realHome, '.cnk', 'gemini-home')
  const isolatedGeminiDir = path.join(isolatedHome, '.gemini')
  mkdirSync(isolatedGeminiDir, { recursive: true, mode: 0o700 })

  for (const file of GEMINI_AUTH_FILES) {
    const src = path.join(realGeminiDir, file)
    const dest = path.join(isolatedGeminiDir, file)
    if (!existsSync(src) || existsSync(dest)) continue
    try {
      symlinkSync(src, dest)
    } catch {
      // Non-fatal: missing auth still surfaces as a normal Gemini CLI auth error.
    }
  }

  const selectedType = readGeminiAuthType(path.join(realGeminiDir, 'settings.json'))
  writeFileSync(
    path.join(isolatedGeminiDir, 'settings.json'),
    JSON.stringify({
      security: { auth: { selectedType } },
      skills: { enabled: false },
      admin: {
        extensions: { enabled: false },
        mcp: { enabled: false },
      },
    }, null, 2),
    { mode: 0o600 },
  )

  return {
    ...baseEnv,
    HOME: isolatedHome,
  }
}

function readGeminiAuthType(settingsPath: string): string {
  try {
    const parsed = JSON.parse(readFileSync(settingsPath, 'utf8')) as unknown
    if (
      parsed &&
      typeof parsed === 'object' &&
      'security' in parsed &&
      parsed.security &&
      typeof parsed.security === 'object' &&
      'auth' in parsed.security &&
      parsed.security.auth &&
      typeof parsed.security.auth === 'object' &&
      'selectedType' in parsed.security.auth &&
      typeof parsed.security.auth.selectedType === 'string'
    ) {
      return parsed.security.auth.selectedType
    }
  } catch {
    // Default below preserves the common OAuth subscription path.
  }
  return 'oauth-personal'
}

type SpawnFn = typeof spawn

export class GeminiAgentAdapter implements AgentAdapter {
  readonly name = 'gemini' as const

  private readonly _activeControllers = new Set<AbortController>()
  private readonly _activeChildren = new Set<GeminiChildProcess>()
  /** Overridable for tests — defaults to node:child_process spawn. */
  _spawn: SpawnFn = spawn

  constructor(private readonly _options: GeminiAdapterOptions = {}) {}

  supportedModels(): readonly string[] {
    return DEFAULT_MODELS
  }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    const ac = new AbortController()
    this._activeControllers.add(ac)
    // Proxy external signal into internal AbortController.
    // Handle already-aborted signal immediately.
    if (args.signal?.aborted) {
      ac.abort()
    } else {
      args.signal?.addEventListener('abort', () => ac.abort(), { once: true })
    }

    yield { type: 'agent_init_started' }

    const { spawnArgs, stdinData } = buildSpawnArgs({
      intent: applyGeminiProjectContext(args.intent, args.spec),
      model: args.model,
    })

    let child: GeminiChildProcess | undefined
    try {
      const c = this._spawn('gemini', spawnArgs, {
        cwd: args.cwd,
        env: prepareGeminiChildEnv(this._options),
        stdio: [stdinData !== null ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      }) as unknown as GeminiChildProcess
      child = c
      this._activeChildren.add(c)
      if (stdinData !== null && c.stdin) {
        c.stdin.write(stdinData, 'utf8')
        c.stdin.end()
      }
    } catch (err: unknown) {
      yield {
        type: 'agent_init_failed',
        reason: toErrorMessage(err),
      }
      this._activeControllers.delete(ac)
      return
    }

    const abortChild = () => {
      terminateChildWithGrace(child)
    }
    ac.signal.addEventListener('abort', abortChild, { once: true })
    // Handle race: if abort fired between args.signal listener (above) and here.
    if (ac.signal.aborted) {
      terminateChildWithGrace(child)
    }

    try {
      await waitForChildSpawn(child)
      yield { type: 'agent_init_ok' }
    } catch (err: unknown) {
      if (child) {
        this._activeChildren.delete(child)
      }
      this._activeControllers.delete(ac)
      yield {
        type: 'agent_init_failed',
        reason: toErrorMessage(err),
      }
      return
    }

    const queue = new AsyncQueue<AgentEvent>()
    const stderrBuf = new BoundedTextBuffer(STDERR_CAP_BYTES)
    let terminalQueued = false
    let sawResult = false
    const translator = makeGeminiTranslator()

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
        const translated = translator.translate(raw)
        for (const evt of translated) {
          if (evt.type === 'usage' && evt.sessionLevel) {
            const currentSessionId = translator.getState().sessionId
            if (currentSessionId) {
              const thoughts = harvestGeminiReasoningTokens(currentSessionId)
              if (thoughts !== undefined) {
                evt.reasoningOutputTokens = thoughts
              }
            }
          }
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
          // Child may still be running (result event arrived before process exit).
          // Kill it so it doesn't become an orphan.
          terminateChildWithGrace(child)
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

    // Buffer stderr — gemini writes non-fatal text here (e.g. "YOLO mode is
    // enabled."). Only treat as fatal once the child exits non-zero.
    child.stderr.on('data', (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      stderrBuf.push(text)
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
        if (child) {
          this._activeChildren.delete(child)
        }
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
            stderrBuf.text().trim() ||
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
        if (child) {
          this._activeChildren.delete(child)
        }
        emitError(toErrorMessage(err))
      })
      .finally(() => {
        ac.signal.removeEventListener('abort', abortChild)
        this._activeControllers.delete(ac)
        if (child) {
          this._activeChildren.delete(child)
        }
      })

    for await (const evt of queue) {
      yield evt
      if (evt.type === 'done' || evt.type === 'error') return
    }
  }

  async cancel(): Promise<void> {
    for (const controller of this._activeControllers) {
      controller.abort()
    }
    this._activeControllers.clear()
    for (const child of this._activeChildren) {
      terminateChildWithGrace(child)
    }
    this._activeChildren.clear()
  }

  planSpec(spec: SubagentSpec | undefined, _args: AgentAdapterStartArgs): AppliedSpec {
    return buildGeminiAppliedSpec(spec)
  }
}

export interface GeminiTranslator {
  translate(raw: unknown): AgentEvent[]
  /** Snapshot of the closure state. Returns a fresh shallow copy each call. */
  getState(): Readonly<TranslatorState>
}

/**
 * Stateful translator factory. Closure state carries `init` metadata + last
 * assistant text across translate() calls so terminal `result` events can
 * synthesize a session-level usage event and a populated done.summary.
 */
export function makeGeminiTranslator(): GeminiTranslator {
  const state: TranslatorState = { lastAssistantText: '' }
  return {
    getState: () => ({ ...state }),
    translate(raw: unknown): AgentEvent[] {
      if (!isRecord(raw) || typeof raw.type !== 'string') return []

      switch (raw.type) {
        case 'init': {
          if (typeof raw.session_id === 'string') state.sessionId = raw.session_id
          if (typeof raw.model === 'string') state.modelFromInit = raw.model
          return []
        }

        case 'message': {
          const text = typeof raw.content === 'string' ? raw.content : ''
          if (!text) return []
          // role:'user' is just the prompt echo — skip to avoid noise.
          if (raw.role === 'user') return []
          // delta:true chunks are streaming partials; emit each so the caller
          // can stream. Non-delta finals are also `message` events.
          if (raw.role === 'assistant') {
            // gemini SDK chunks the assistant turn across multiple message
            // events (no final-recap with full text). Concat partials so
            // `done.summary` reflects the whole answer. A non-delta event is
            // treated as a final-recap and replaces the buffer.
            if (raw.delta === true) {
              state.lastAssistantText += text
            } else {
              state.lastAssistantText = text
            }
            return [{ type: 'message', text }]
          }
          return [{ type: 'thought', text }]
        }

        case 'tool_use': {
          const name = typeof raw.tool_name === 'string' ? raw.tool_name : ''
          const callId = typeof raw.tool_id === 'string' ? raw.tool_id : ''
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

        case 'tool_result': {
          const callId = typeof raw.tool_id === 'string' ? raw.tool_id : ''
          if (!callId) return []
          const status = typeof raw.status === 'string' ? raw.status : ''
          const errBlock = isRecord(raw.error) ? raw.error : null
          // tool_result with status='error' is a per-call failure the model is
          // expected to recover from. Surface it as a tool_result and let the
          // agent loop continue; do NOT emit a session-level error event.
          const result: Record<string, unknown> = { status, output: raw.output }
          if (errBlock) result.error = errBlock
          return [{ type: 'tool_result', callId, result, ...(status === 'error' ? { isError: true } : {}) }]
        }

        case 'result': {
          const stats = isRecord(raw.stats) ? (raw.stats as GeminiResultStats) : undefined
          const status = typeof raw.status === 'string' ? raw.status.toLowerCase() : ''
          const usage = buildSessionUsage(state, stats)
          // Success-class statuses: 'success', 'ok', 'completed'.
          // Empty/missing status → usage only (no terminal event).
          // Any other non-empty status (error/failure/cancelled/partial) → terminal error.
          if (!status) {
            return [usage]
          }
          if (status === 'success' || status === 'ok' || status === 'completed') {
            return [usage, { type: 'done', summary: state.lastAssistantText }]
          }
          const errorMessage = extractGeminiResultError(raw.error)
          const message = errorMessage
            ? `gemini result status=${status}: ${errorMessage}`
            : `gemini result status=${status}`
          return [usage, buildErrorEvent(message, isRecord(raw.error) ? raw.error : {})]
        }

        default:
          return []
      }
    },
  }
}

/**
 * Backwards-compat wrapper for callers that don't carry translator state.
 * Each call gets a fresh translator — state is discarded after the single
 * translate. Use `makeGeminiTranslator()` directly when accumulating state
 * across an event stream.
 *
 * @deprecated Prefer `makeGeminiTranslator()` — this stateless wrapper drops
 * `init` metadata + last-assistant text, so terminal `result` events cannot
 * synthesize a populated `done.summary` or session-level usage.
 */
export function translateGeminiEvent(raw: unknown): AgentEvent[] {
  return makeGeminiTranslator().translate(raw)
}

const STDERR_CAP_BYTES = 1_048_576 // 1 MB

/**
 * Bounded FIFO of UTF-8 strings. push() evicts oldest chunks (and trims the
 * head chunk if needed) to stay under capBytes. Used to bound stderr buffer
 * for chatty children (verbose/debug builds).
 */
export class BoundedTextBuffer {
  private _chunks: string[] = []
  private _bytes = 0

  constructor(private readonly _capBytes: number) {}

  push(text: string): void {
    if (!text) return
    this._chunks.push(text)
    this._bytes += text.length
    while (this._bytes > this._capBytes && this._chunks.length > 0) {
      const head = this._chunks[0] as string
      const overflow = this._bytes - this._capBytes
      if (head.length <= overflow) {
        this._chunks.shift()
        this._bytes -= head.length
      } else {
        this._chunks[0] = head.slice(overflow)
        this._bytes -= overflow
      }
    }
  }

  text(): string {
    return this._chunks.join('')
  }

  bytes(): number {
    return this._bytes
  }
}

/**
 * Killable surface used by terminateChildWithGrace. Real ChildProcess
 * satisfies this; tests pass a fake.
 */
export interface KillableChild {
  readonly killed: boolean
  kill(signal?: NodeJS.Signals | number): boolean
  once(event: 'close', cb: () => void): unknown
}

const SIGKILL_GRACE_MS = 5000

/**
 * Send SIGTERM, wait `graceMs` for the child to close, then escalate to
 * SIGKILL if still alive. No-op if the child is already killed.
 */
export function terminateChildWithGrace(
  child: KillableChild,
  graceMs: number = SIGKILL_GRACE_MS,
): void {
  if (child.killed) return
  let exited = false
  child.once('close', () => {
    exited = true
  })
  child.kill('SIGTERM')
  setTimeout(() => {
    if (!exited && !child.killed) child.kill('SIGKILL')
  }, graceMs)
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
  const codeSource = typeof raw.code === 'string'
    ? raw.code
    : typeof raw.type === 'string'
      ? raw.type
      : ''
  const code = codeSource.toLowerCase()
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

  if (
    normalizedMessage.includes('requested entity was not found') ||
    normalizedMessage.includes('model not found')
  ) {
    return { kind: 'model_not_found', retryable: false }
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

function extractGeminiResultError(error: unknown): string | undefined {
  if (typeof error === 'string') return error.trim() || undefined
  if (!isRecord(error)) return undefined
  const message = error.message
  if (typeof message === 'string' && message.trim()) return message.trim()
  const type = error.type
  if (typeof type === 'string' && type.trim()) return type.trim()
  try {
    return JSON.stringify(error)
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function toTokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * Returns the name of the model with the largest `input_tokens` from the
 * `result.stats.models` map. Ties are broken by insertion order — first
 * encountered wins (deterministic per V8 / ECMA-262 string-key order).
 * Falls back to the supplied `fallback` (typically `init.model`) when the
 * map is absent or empty. Returns undefined when both are absent.
 */
export function pickPrimaryModel(
  models: Record<string, { input_tokens?: number }> | undefined,
  fallback: string | undefined,
): string | undefined {
  if (!models) return fallback
  const entries = Object.entries(models)
  if (entries.length === 0) return fallback
  let bestName: string | undefined
  let bestTokens = -1
  for (const [name, m] of entries) {
    const t = typeof m?.input_tokens === 'number' ? m.input_tokens : 0
    if (t > bestTokens) {
      bestTokens = t
      bestName = name
    }
  }
  return bestName ?? fallback
}

/**
 * Glob gemini-cli session files in ~/.gemini/tmp/ and sum reasoning tokens
 * (thoughts) across all gemini messages matching the sessionId.
 *
 * NOTE: This function is synchronous and relies on reading files directly from
 * the filesystem (`~/.gemini/tmp/`). This makes it inherently coupled to the
 * Gemini CLI's internal storage mechanism and is potentially fragile if that
 * mechanism changes. It is called from the stream-json parser callback, which
 * runs on the same call stack as the close-handler in `start()`. Async file
 * I/O fire-and-forgets the Promise and races `waitForChildClose` — when the
 * close-handler runs first, it sees `terminalQueued=false` and emits a
 * synthetic `done` + `queue.end()`, dropping the real usage+done events the
 * async closure would have pushed.
 *
 * Reads ~1-3 small JSON files per call → ms-cheap; the brief block during
 * adapter teardown is negligible.
 */
export function harvestGeminiReasoningTokens(
  sessionId: string,
): number | undefined {
  const slice = sessionId.slice(0, 8)
  const home = os.homedir()
  const tmpBase = path.join(home, '.gemini', 'tmp')
  try {
    const projects = readdirSync(tmpBase)
    let totalThoughts = 0
    let found = false
    for (const project of projects) {
      const chatsDir = path.join(tmpBase, project, 'chats')
      try {
        const files = readdirSync(chatsDir)
        for (const file of files) {
          if (file.startsWith('session-') && file.endsWith(`-${slice}.json`)) {
            const content = readFileSync(path.join(chatsDir, file), 'utf8')
            const data = JSON.parse(content)
            if (data.sessionId === sessionId && Array.isArray(data.messages)) {
              found = true
              for (const msg of data.messages) {
                if (
                  msg.type === 'gemini' &&
                  msg.tokens &&
                  typeof msg.tokens.thoughts === 'number'
                ) {
                  totalThoughts += msg.tokens.thoughts
                }
              }
            }
          }
        }
      } catch {
        continue
      }
    }
    return found ? totalThoughts : undefined
  } catch {
    return undefined
  }
}

/**
 * Synthesize the cnk session-level `usage` AgentEvent from translator state +
 * `result.stats`. Always sets `costUsd: 0` and `serviceTier: 'free-oauth'`
 * (gemini OAuth-from-cache free tier).
 *
 * `numTurns` is mapped from `stats.tool_calls`. Note: gemini's `tool_calls`
 * counts tool invocations, not agent turns — the claude adapter's
 * `numTurns` comes from `result.num_turns` (true agent-turn count). Consumers
 * comparing across adapters should treat gemini's `numTurns` as a tool-rounds
 * proxy, not a strict turn count.
 *
 * `total_tokens` aliases on the stats payload are not forwarded — `input` is
 * the canonical uncached input-token count (falling back to `input_tokens` if
 * `input` is missing).
 */
export function buildSessionUsage(
  state: TranslatorState,
  stats: GeminiResultStats | undefined,
): Extract<AgentEvent, { type: 'usage' }> {
  const primaryModel = pickPrimaryModel(stats?.models, state.modelFromInit)
  const usage: Extract<AgentEvent, { type: 'usage' }> = {
    type: 'usage',
    sessionLevel: true,
    inputTokens: toTokenCount(stats?.input ?? stats?.input_tokens),
    outputTokens: toTokenCount(stats?.output_tokens),
    cachedTokens: toTokenCount(stats?.cached),
    // Gemini caches server-implicit (no caller-side cache write); these fields
    // exist for shape parity with claude.ts and are always zero.
    cacheCreationInputTokens: 0,
    ephemeral5mInputTokens: 0,
    ephemeral1hInputTokens: 0,
    costUsd: 0,
    serviceTier: 'free-oauth',
  }
  if (typeof stats?.duration_ms === 'number' && Number.isFinite(stats.duration_ms)) {
    usage.durationMs = stats.duration_ms
  }
  // `numTurns` in Gemini is mapped from `stats.tool_calls`, which counts tool
  // invocations, not agent turns. Consumers comparing across adapters should
  // treat gemini's `numTurns` as a tool-rounds proxy, not a strict turn count.
  if (typeof stats?.tool_calls === 'number' && Number.isFinite(stats.tool_calls)) {
    usage.numTurns = stats.tool_calls
  }
  if (primaryModel) usage.model = primaryModel
  if (state.sessionId) usage.sessionId = state.sessionId
  return usage
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err))
}

function toErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

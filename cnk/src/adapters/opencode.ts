/**
 * OpenCode adapter — wraps @opencode-ai/sdk in-process.
 * Auth: OpenCode providers configured via ~/.opencode or ~/.config/opencode.
 *
 * Uses native ESM `await import('@opencode-ai/sdk')` — cnk is "type":"module"
 * so no CJS/ESM workaround needed (unlike the old chanakya adapter which used
 * a Function-constructed dynamic import to evade the CommonJS compiler).
 *
 * CRITICAL — server shutdown:
 * createOpencodeServer starts a local HTTP server on a free port. Without an
 * explicit close() call the server leaks an event-loop handle and pins the Node
 * process post-terminal. This is the issue PR #372 worked around in old chanakya
 * via a 500ms unconditional process.exit(); cnk has no such force-exit so the
 * adapter MUST close the server on every exit path (done / error / cancel).
 *
 * The AbortController's signal is passed to createOpencodeServer so that
 * calling cancel() (→ ac.abort()) also triggers the server's own self-close,
 * unblocking any in-flight SSE it.next() reliably.
 */

import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent } from '../adapter.js'

export interface OpencodeAdapterOptions {
  permissionMode?: 'default' | 'plan' | 'acceptEdits' | 'bypassPermissions'
}

/**
 * Map a permissionMode to the 4-gate opencode server config.
 *
 * Rules (per reference_opencode_sdk_headless_permission_gates):
 * - external_directory MUST always be 'allow' to avoid macOS /var/folders
 *   symlink stall regardless of permissionMode.
 * - bypassPermissions (or unset) → all 4 gates allow (current behaviour).
 * - default / plan → edit/bash ask (approval required), webfetch/external_directory allow.
 * - acceptEdits → edit allow, bash ask, webfetch/external_directory allow.
 *
 * Exported for unit tests.
 */
export function permissionGates(
  mode?: 'default' | 'plan' | 'acceptEdits' | 'bypassPermissions',
): { edit: 'allow' | 'ask'; bash: 'allow' | 'ask'; webfetch: 'allow'; external_directory: 'allow' } {
  switch (mode) {
    case 'default':
    case 'plan':
      return { edit: 'ask', bash: 'ask', webfetch: 'allow', external_directory: 'allow' }
    case 'acceptEdits':
      return { edit: 'allow', bash: 'ask', webfetch: 'allow', external_directory: 'allow' }
    case 'bypassPermissions':
    default:
      return { edit: 'allow', bash: 'allow', webfetch: 'allow', external_directory: 'allow' }
  }
}

// CI-allow-literal — adapter must pass provider/model strings to the SDK directly.
// Default = opencode/hy3-preview-free: the only model that works out of the box
// for users with only the zen-bundled `~/.local/share/opencode/auth.json` (no
// payment method, no provider keys). anthropic/claude-* requires either a paid
// zen plan OR a direct anthropic key via `opencode auth login`. Override via
// args.model (or CNK_LIVE_OPENCODE_MODEL in the live test) for paid models.
const DEFAULT_MODEL = 'opencode/hy3-preview-free' // CI-allow-literal

// CI-allow-literal
// Free zen-tier models first (no billing required), then paid-tier examples.
const DEFAULT_SUPPORTED_MODELS = [
  'opencode/hy3-preview-free',     // CI-allow-literal — free zen tier
  'opencode/minimax-m2.5-free',    // CI-allow-literal — free zen tier
  'anthropic/claude-sonnet-4-6',   // CI-allow-literal — paid zen / direct key
  'anthropic/claude-haiku-4-5',    // CI-allow-literal — paid zen / direct key
  'anthropic/claude-opus-4-5',     // CI-allow-literal — paid zen / direct key
  'openai/gpt-4.1',                // CI-allow-literal — direct key
] as const

export class OpencodeAgentAdapter implements AgentAdapter {
  readonly name = 'opencode' as const

  private _abort: AbortController | null = null
  private _client: any | null = null
  private _sessionId: string | null = null

  constructor(private readonly _options: OpencodeAdapterOptions = {}) {}

  supportedModels(): readonly string[] {
    return DEFAULT_SUPPORTED_MODELS
  }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    const ac = new AbortController()
    this._abort = ac
    this._client = null
    this._sessionId = null

    // Bridge external signal → internal controller.
    // L93: pre-check aborted before adding listener to avoid stale-listener leak;
    // store handler ref so we can removeEventListener in finally.
    const _abortHandler = () => ac.abort()
    if (args.signal?.aborted) {
      ac.abort()
    } else {
      args.signal?.addEventListener('abort', _abortHandler, { once: true })
    }

    yield { type: 'agent_init_started' }

    // Load SDK — dynamic import kept as ESM-native (no Function trick needed).
    let sdk: typeof import('@opencode-ai/sdk')
    try {
      sdk = await import('@opencode-ai/sdk')
    } catch (err: unknown) {
      yield {
        type: 'agent_init_failed',
        reason: `Failed to load @opencode-ai/sdk: ${err instanceof Error ? err.message : String(err)}`,
      }
      return
    }

    // Tracks whether a terminal event (done/error) has been yielded so the
    // outer catch block doesn't emit a duplicate on throw-after-terminal.
    let yieldedTerminal = false

    // Tracks tool callIDs we've already emitted a `tool_call` for. OpenCode
    // sends three message.part.updated events per tool (status pending → running
    // → completed); we emit `tool_call` once on first running/completed sighting,
    // and `tool_result` on completed.
    const seenCallIds = new Set<string>()

    // server is declared outside the try so finally can always close it.
    let server: { url: string; close(): void } | null = null

    try {
      // Boot the local HTTP server. SDK auto-picks a free port.
      // Passing ac.signal means server self-closes when cancel() aborts the
      // controller, which unblocks any pending SSE it.next() call.
      // Pre-allow every permission gate the server can ask for. Without these
      // the server emits a `permission.asked` SSE event and stalls the tool
      // call indefinitely waiting for a TUI reply that never arrives in
      // headless cnk dispatch. external_directory matters specifically because
      // macOS /var/folders/... resolves to /private/var/folders/... — opencode
      // treats this as an out-of-tree path even when args.cwd is set.
      server = await sdk.createOpencodeServer({
        signal: ac.signal,
        config: {
          permission: permissionGates(this._options.permissionMode),
        },
      })

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const client: any = sdk.createOpencodeClient({ baseUrl: server.url, directory: args.cwd } as any)
      this._client = client

      // Create a fresh session.
      // SDK 1.14+ wraps responses in { data, request, response }; fall back
      // to the legacy flat shape just in case.
      const sessionResult = await client.session.create({})
      // L146: both paths can be undefined — narrow to string | undefined before use.
      const sid: string | undefined = sessionResult?.data?.id ?? sessionResult?.id
      if (!sid) throw new Error('session.create() did not return a session id')
      this._sessionId = sid

      // Subscribe to the global event stream and prime the SSE connection
      // BEFORE firing the prompt. Without priming, createSseClient returns a
      // lazy generator whose underlying fetch() only runs on the first next()
      // call — which is too late when promptAsync resolves quickly and the
      // server emits session.idle in the gap.
      const { stream: eventStream } = await client.event.subscribe()
      const it: AsyncIterator<any> = (eventStream as AsyncIterable<any>)[Symbol.asyncIterator]()
      const firstEvtPromise = it.next()
      // L161: capture rejection so it surfaces at await site below, not silently.
      // The .catch() only suppresses the unhandled-rejection warning; original
      // promise still rejects and throws at await firstEvtPromise (L~195).
      let _firstEvtError: unknown
      firstEvtPromise.catch((err) => { _firstEvtError = err })

      // Parse model string — expected format: "<provider>/<model>".
      const modelStr = args.model ?? DEFAULT_MODEL
      const slashIdx = modelStr.indexOf('/')
      if (slashIdx < 0) {
        throw new Error(`Invalid model id "${modelStr}" — expected <provider>/<model>`)
      }
      const providerID = modelStr.slice(0, slashIdx)
      const modelID = modelStr.slice(slashIdx + 1)

      // Fire the prompt asynchronously — SSE is already connected.
      await client.session.promptAsync({
        path: { id: sid },
        body: {
          model: { providerID, modelID },
          agent: 'build',
          parts: [{ type: 'text', text: args.intent }],
        },
      })

      yield { type: 'agent_init_ok' }

      // Await the first primed SSE event.
      let cur: IteratorResult<any>
      try {
        cur = await firstEvtPromise
      } catch (err) {
        yieldedTerminal = true
        yield {
          type: 'error',
          kind: 'unknown',
          message: err instanceof Error ? err.message : String(err),
          retryable: true,
        }
        return
      }

      // Drain the SSE stream, translating SDK events → AgentEvent.
      while (!cur.done) {
        // Fallback abort check — the SSE stream may not terminate immediately
        // when the server self-closes; this ensures we exit promptly.
        if (ac.signal.aborted) {
          if (!yieldedTerminal) {
            yieldedTerminal = true
            yield { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
          }
          break
        }

        const outEvents = translateEvent(cur.value, sid, seenCallIds)
        for (const out of outEvents) {
          // fix-list opencode.ts:348: a session.idle (translated to `done`)
          // arriving after cancel must surface as `error: cancelled`, not a
          // misleading clean completion.
          const transformed: AgentEvent =
            out.type === 'done' && ac.signal.aborted
              ? { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
              : out
          // fix-list opencode.ts:213: use ||= so a non-terminal event later
          // in the same batch can never reset a terminal flag back to false.
          yieldedTerminal ||= transformed.type === 'done' || transformed.type === 'error'
          yield transformed
          if (yieldedTerminal) break
        }
        if (yieldedTerminal) break

        // Advance iterator — catch connection-close errors from server shutdown.
        try {
          cur = await it.next()
        } catch (err) {
          if (!yieldedTerminal) {
            yieldedTerminal = true
            yield ac.signal.aborted
              ? { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
              : classifyOpencodeError(err)
          }
          break
        }
      }

      // fix-list opencode.ts:200 (CRIT, seen 6×): SSE stream closed cleanly
      // (cur.done=true) without ever emitting session.idle/session.error.
      // Without this, the dispatch pump never sees a terminal and tail polls
      // forever. Surface as an explicit error so the orchestrator retries.
      if (!yieldedTerminal && cur.done) {
        yieldedTerminal = true
        yield {
          type: 'error',
          kind: 'unknown',
          message: 'opencode SSE stream ended without a terminal event',
          retryable: true,
        }
      }
    } catch (err: unknown) {
      // Outer catch — handles throws from boot / session.create / promptAsync.
      if (!yieldedTerminal) {
        const msg = err instanceof Error ? err.message : String(err)
        if (ac.signal.aborted) {
          yield { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
        } else if (this._sessionId === null) {
          yield { type: 'agent_init_failed', reason: msg }
        } else {
          yield { type: 'error', kind: 'unknown', message: msg, retryable: false }
        }
      }
    } finally {
      // L93: remove external signal listener to prevent leak on normal exit.
      args.signal?.removeEventListener('abort', _abortHandler)
      // CRITICAL: close the local HTTP server on every exit path.
      // close() is synchronous and safe to call even if the signal already
      // triggered server self-close (the SDK handles double-close gracefully).
      // Called at: cnk/src/adapters/opencode.ts — finally block.
      if (server) {
        try { server.close() } catch { /* ignore double-close */ }
        server = null
      }
      this._client = null
      this._sessionId = null
    }
  }

  async cancel(): Promise<void> {
    // Abort the in-flight session so the server stops processing, then abort
    // the controller. The controller's signal is wired to the server so the
    // HTTP server self-closes, which unblocks any pending SSE it.next().
    if (this._client && this._sessionId) {
      await (this._client as any)
        .session.abort({ path: { id: this._sessionId } })
        .catch((err: unknown) => console.error('[opencode] session.abort failed:', err))
    }
    this._abort?.abort()
  }
}

/**
 * Classify an SSE/transport error into a typed AgentEvent. Recognises HTTP
 * 401/403 (auth) and 429 / rate-limit / quota (rate_limit). Defaults to
 * unknown / non-retryable. Exported for unit tests.
 */
export function classifyOpencodeError(err: unknown): Extract<AgentEvent, { type: 'error' }> {
  const message = err instanceof Error ? err.message : String(err)
  const lower = message.toLowerCase()
  // Some SDK errors carry a numeric status field on the thrown object.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const status = typeof (err as any)?.status === 'number' ? (err as any).status : null

  if (status === 401 || status === 403 || lower.includes('unauthorized') || lower.includes('authentication')) {
    return { type: 'error', kind: 'auth', message, retryable: false }
  }
  if (
    status === 429 ||
    lower.includes('rate limit') ||
    lower.includes('rate-limit') ||
    lower.includes('quota') ||
    lower.includes('resource_exhausted')
  ) {
    return { type: 'error', kind: 'rate_limit', message, retryable: true, retryAfterMs: 60_000 }
  }
  return { type: 'error', kind: 'unknown', message, retryable: false }
}

/**
 * Translate a raw OpenCode SSE event into zero, one, or two AgentEvents.
 * Events for other sessions are filtered out (sessionID mismatch).
 *
 * Tool parts: OpenCode emits three message.part.updated events per tool —
 * status pending (empty input) → running (full input) → completed (output).
 * We skip pending, emit `tool_call` on first running/completed sighting (the
 * `seenCallIds` set dedupes), and emit `tool_result` on completed. Tool input
 * lives at part.state.input (NOT part.input — that path was the original bug).
 */
export function translateEvent(
  evt: any,
  sessionId: string,
  seenCallIds: Set<string>,
): AgentEvent[] {
  // Strict per-session filter (fix-list opencode.ts:291). Events without a
  // sessionID could otherwise leak across sessions or pollute the JSONL of
  // arbitrary subagents. Server-level events with no session context are
  // dropped by design — handle them upstream if needed.
  if (evt?.properties?.sessionID !== sessionId) return []

  switch (evt?.type) {
    case 'message.part.updated': {
      const part = evt.properties?.part
      if (!part) return []
      if (part.type === 'reasoning') return [{ type: 'thought', text: String(part.text ?? '') }]
      if (part.type === 'text') return [{ type: 'message', text: String(part.text ?? '') }]
      if (part.type === 'tool') {
        const callId = String(part.callID ?? part.id ?? '')
        const name = String(part.tool ?? '')
        const state = part.state ?? {}
        const status = state.status

        // Skip pending — input is empty placeholder, running carries the args.
        if (status === 'pending') return []

        // L300: drop tool events with empty callId — they would poison any
        // callId-keyed state machine (e.g. tool_call without a stable id).
        if (!callId) return []

        const out: AgentEvent[] = []

        // Emit tool_call once on first running/completed/failed/error sighting
        // per callId (fix-list opencode.ts:322 — failed/error were dropped
        // entirely, leaving orphan tool_calls in any callId-keyed state).
        const isTerminalCall =
          status === 'completed' || status === 'failed' || status === 'error'
        if (
          (status === 'running' || isTerminalCall) &&
          !seenCallIds.has(callId)
        ) {
          seenCallIds.add(callId)
          out.push({
            type: 'tool_call',
            name,
            args: (state.input as Record<string, unknown>) ?? {},
            callId,
          })
        }

        // Emit tool_result on any terminal status so the protocol state-
        // machine closes. Per-call failure must surface as tool_result, not
        // a session-level error (matches gemini.ts:407 pattern).
        // L320: set isError:true on failed/error statuses so upstream can
        // distinguish tool errors from successful results.
        if (isTerminalCall) {
          const isError = status !== 'completed'
          const result =
            status === 'completed'
              ? (state.output ?? state.metadata ?? null)
              : { status, error: state.error ?? state.message ?? null, output: state.output ?? null }
          out.push({ type: 'tool_result', callId, result, ...(isError ? { isError: true } : {}) })
        }

        return out
      }
      return []
    }

    case 'message.updated': {
      const tokens = evt.properties?.message?.tokens
      if (tokens && typeof tokens.input === 'number') {
        return [{
          type: 'usage',
          inputTokens: Number(tokens.input ?? 0),
          outputTokens: Number(tokens.output ?? 0),
          cachedTokens: Number(tokens.cached ?? 0),
        }]
      }
      return []
    }

    case 'session.idle':
      return [{ type: 'done', summary: '' }]

    case 'session.error':
      return [{
        type: 'error',
        kind: 'unknown',
        // SDK error shape: { name, data: { message } } — fall back to .message
        message: String(
          evt.properties?.error?.data?.message ??
          evt.properties?.error?.message ??
          'unknown error',
        ),
        retryable: false,
      }]

    default:
      return []
  }
}

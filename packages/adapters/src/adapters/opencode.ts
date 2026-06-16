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
import type { AppliedSpec, SubagentSpec } from '../spec.js'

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

// D7: DEFAULT_MODEL bumped from opencode/hy3-preview-free (retired, "Model not found")
// to a currently available free zen-tier model.
// 2026-05-25 smoke: opencode/minimax-m2.5-free is retired; nemotron-3-super-free works.
// 2026-06-16 smoke: opencode/nemotron-3-super-free is retired ("Model not found");
// nemotron-3-ultra-free works. This literal is a fallback only — catalog.ts's
// BUILTIN_ADAPTER_MODEL_CATALOG (catalog-data.ts) is the source of truth that
// dispatch actually resolves against (not imported here to avoid a circular
// import: catalog.ts -> adapters/index.ts -> opencode.ts). Keep both in sync;
// `cnk catalog` regenerates catalog-data.ts.
// CI-allow-literal — adapter must pass provider/model strings to the SDK directly.
const DEFAULT_MODEL = 'opencode/nemotron-3-ultra-free' // CI-allow-literal

// CI-allow-literal
// D7: Updated model list. Free zen-tier first (no billing required), then paid/manual.
// Source-of-truth catalog query: client.config.providers() — dynamic catalog is
// out of scope; cnk maintains a curated stable set.
const DEFAULT_SUPPORTED_MODELS = [
  'opencode/nemotron-3-ultra-free', // CI-allow-literal — free zen tier, live-smoked 2026-06-16 (super-free retired)
  'opencode/deepseek-v4-flash-free', // CI-allow-literal — free zen tier, timed out in 2026-05-25 smoke
  'opencode/minimax-m2.7',         // CI-allow-literal — paid zen
  'opencode/claude-sonnet-4-6',    // CI-allow-literal — paid zen / direct anthropic key
  'opencode/claude-opus-4-7',      // CI-allow-literal — paid zen
  'opencode/claude-haiku-4-5',     // CI-allow-literal — paid zen
  'opencode/gpt-5.5',              // CI-allow-literal — paid zen
  'opencode/gpt-5.4',              // CI-allow-literal — paid zen
  'opencode/gpt-5.3-codex',        // CI-allow-literal — paid zen
  'opencode/gemini-3.1-pro',       // CI-allow-literal — paid zen
  'anthropic/claude-sonnet-4-6',   // CI-allow-literal — direct anthropic key
  'openai/gpt-4.1',                // CI-allow-literal — direct openai key
] as const

/**
 * Prepend the project contract (AGENTS.md/CLAUDE.md) to the intent, mirroring
 * claude.ts's agent-prompt prepend. opencode's `build` agent has no native
 * subagent/persona config surface exposed via the SDK, so the contract can
 * only reach the model via the prompt text itself — fidelity is
 * 'prompt-prepend', not 'native-inject'. Returns the intent unchanged when no
 * contractText is set.
 */
export function applyOpencodeProjectContext(intent: string, spec: SubagentSpec | undefined): string {
  if (!spec?.projectContext?.contractText) return intent
  return `# Project contract (AGENTS.md)\n${spec.projectContext.contractText}\n\n${intent}`
}

/**
 * Pure fidelity report for the opencode adapter. The SDK's `build` agent has
 * no persona, skills, or confinement config surface — only the project
 * contract (prompt-prepend) and costBudget.model map onto real capabilities.
 */
export function buildOpencodeAppliedSpec(spec: SubagentSpec | undefined): AppliedSpec {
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
    // B6: capture session start so the session-level usage event reports wall
    // time across the full run, not just the last assistant message's
    // info.time.completed - info.time.created window (which was 5-10× short).
    const sessionStartMs = Date.now()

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
    const emittedTextByPartId = new Map<string, string>()

    // D3/D5: Session-level state for usage + done.summary harvest.
    // lastAssistant: cached final assistant info from message.updated events.
    // On session.idle we build ONE sessionLevel:true usage event from this.
    let lastAssistant: any | null = null

    // D5: Text-part accumulation for done.summary.
    // textByPartId: maps part.id → latest cumulative part.text (overwrite-not-append;
    //   OpenCode message.part.updated carries full cumulative text on each event).
    // partOrderByMessageId: insertion-ordered list of partIDs per messageID.
    // lastAssistantMessageId: id of the most recently seen assistant message.
    const textByPartId = new Map<string, string>()
    const partOrderByMessageId = new Map<string, string[]>()
    let lastAssistantMessageId: string | null = null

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
      // Captured to suppress unhandled-rejection warning; actual error surfaces at the await site.
      firstEvtPromise.catch(() => {})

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
          parts: [{ type: 'text', text: applyOpencodeProjectContext(args.intent, args.spec) }],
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
            // B6/B1 parity: flush captured session-level usage BEFORE the
            // cancelled-error so cost telemetry survives mid-stream cancel.
            // Mirrors the done/error paths below; without this the four
            // cancelled-yield sites silently dropped accumulated tokens.
            if (lastAssistant !== null) {
              const usageEvt = buildSessionUsageFromAssistantMessage(lastAssistant, sessionStartMs)
              if (usageEvt !== null) yield usageEvt
            }
            yield { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
          }
          break
        }

        // D3/D5: Capture session-level state BEFORE translateEvent (which drops
        // message.updated entirely under D2). State capture runs on raw SSE value.
        if (cur.value?.properties?.sessionID === sid) {
          // D3: Cache latest assistant info for session-level usage at terminal.
          if (
            cur.value.type === 'message.updated' &&
            cur.value.properties.info?.role === 'assistant'
          ) {
            lastAssistant = cur.value.properties.info
            // D5: Track last assistant message id for text-part lookup.
            lastAssistantMessageId = cur.value.properties.info.id ?? null
          }

          // D5: Accumulate text parts (overwrite semantics — each event carries
          // cumulative text, not delta-only; spike fixture §2 confirms this).
          if (
            cur.value.type === 'message.part.updated' &&
            cur.value.properties.part?.type === 'text'
          ) {
            const p = cur.value.properties.part
            textByPartId.set(p.id, String(p.text ?? ''))
            if (!partOrderByMessageId.has(p.messageID)) {
              partOrderByMessageId.set(p.messageID, [])
            }
            const order = partOrderByMessageId.get(p.messageID)!
            if (!order.includes(p.id)) order.push(p.id)
          }
        }

        const outEvents = translateEvent(cur.value, sid, seenCallIds, emittedTextByPartId)
        for (const out of outEvents) {
          // fix-list opencode.ts:348: a session.idle (translated to `done`)
          // arriving after cancel must surface as `error: cancelled`, not a
          // misleading clean completion.
          if (out.type === 'done' && ac.signal.aborted) {
            yieldedTerminal = true
            // B6/B1 parity: flush captured usage before cancelled override.
            if (lastAssistant !== null) {
              const usageEvt = buildSessionUsageFromAssistantMessage(lastAssistant, sessionStartMs)
              if (usageEvt !== null) yield usageEvt
            }
            yield { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
            break
          }

          // D3/D5: On clean done, emit session-level usage FIRST, then done
          // with harvested summary (replacing translateEvent's empty summary).
          if (out.type === 'done' && !ac.signal.aborted) {
            // D3: Emit one sessionLevel:true usage event if we captured lastAssistant.
            if (lastAssistant !== null) {
              const usageEvt = buildSessionUsageFromAssistantMessage(lastAssistant, sessionStartMs)
              if (usageEvt !== null) {
                yield usageEvt
              }
            }

            // D5: Build summary from accumulated text parts of last assistant message.
            const pids = lastAssistantMessageId
              ? (partOrderByMessageId.get(lastAssistantMessageId) ?? [])
              : []
            const summary = pids.map(pid => textByPartId.get(pid) ?? '').join('').trim()

            yieldedTerminal = true
            yield { type: 'done', summary }
            break
          }

          // B1: parity with claude.ts §4.3 path 3 — when terminating with
          // `error` (session.error → translateEvent → error), emit any
          // captured session-level usage BEFORE the error so cost telemetry
          // survives the failure. Without this, sessions that errored after
          // assistant token use reported zero usage to the harness.
          if (out.type === 'error' && lastAssistant !== null) {
            const usageEvt = buildSessionUsageFromAssistantMessage(lastAssistant, sessionStartMs)
            if (usageEvt !== null) yield usageEvt
          }
          // fix-list opencode.ts:213: use ||= so a non-terminal event later
          // in the same batch can never reset a terminal flag back to false.
          yieldedTerminal ||= out.type === 'done' || out.type === 'error'
          yield out
          if (yieldedTerminal) break
        }
        if (yieldedTerminal) break

        // Advance iterator — catch connection-close errors from server shutdown.
        try {
          cur = await it.next()
        } catch (err) {
          if (!yieldedTerminal) {
            yieldedTerminal = true
            // B6/B1 parity: flush captured usage before terminal yield on
            // either branch (cancelled OR transport error). The classified
            // error path also benefits — usage survives a server crash mid-
            // session as long as we got at least one assistant message.
            if (lastAssistant !== null) {
              const usageEvt = buildSessionUsageFromAssistantMessage(lastAssistant, sessionStartMs)
              if (usageEvt !== null) yield usageEvt
            }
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
          // B6/B1 parity: flush captured usage before cancelled-error in
          // outer-catch path (throws from boot/session.create/promptAsync
          // racing a caller cancel after assistant tokens were captured).
          if (lastAssistant !== null) {
            const usageEvt = buildSessionUsageFromAssistantMessage(lastAssistant, sessionStartMs)
            if (usageEvt !== null) yield usageEvt
          }
          yield { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
        } else if (this._sessionId === null) {
          yield { type: 'agent_init_failed', reason: msg }
        } else {
          // D6: Wire typed-error helper for transport-throw shapes that match
          // known OpenCode SDK typed error names. Fall through to string-search
          // classifyOpencodeError for generic fetch/network errors.
          const typedNames = [
            'ProviderAuthError', 'MessageOutputLengthError', 'MessageAbortedError',
            'ApiError', 'APIError', 'UnknownError',
          ]
          const errAny = err as any
          if (errAny?.name && typedNames.includes(errAny.name)) {
            yield classifyOpencodeTypedError(errAny)
          } else {
            yield { type: 'error', kind: 'unknown', message: msg, retryable: false }
          }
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

  planSpec(spec: SubagentSpec | undefined, _args: AgentAdapterStartArgs): AppliedSpec {
    return buildOpencodeAppliedSpec(spec)
  }
}

/**
 * Build a session-level `usage` AgentEvent from the final AssistantMessage `info`
 * captured from a `message.updated` SSE event with `properties.info.role === 'assistant'`.
 *
 * D4 (spec §3): maps OpenCode wire token fields to claude.ts canonical shape.
 * Token paths: info.tokens.{input, output, reasoning, cache.{read, write}}.
 * Wire reality confirmed by spike fixture 2026-05-09 — real path is properties.info
 * NOT properties.message (which was the original adapter bug).
 *
 * Returns null if info is null/undefined or info.role !== 'assistant'.
 * Exported for unit tests.
 */
export function buildSessionUsageFromAssistantMessage(info: any, sessionStartMs?: number): AgentEvent | null {
  if (!info || info.role !== 'assistant') return null

  const tokens = info.tokens
  const cacheRead = tokens?.cache?.read
  const cacheWrite = tokens?.cache?.write

  return {
    type: 'usage',
    inputTokens: Number(tokens?.input ?? 0),
    outputTokens: Number(tokens?.output ?? 0),
    cachedTokens: Number(cacheRead ?? 0),
    cacheCreationInputTokens: Number(cacheWrite ?? 0),
    reasoningOutputTokens: Number(tokens?.reasoning ?? 0),
    ephemeral5mInputTokens: 0,  // OpenCode does not expose 5m/1h breakdown
    ephemeral1hInputTokens: 0,  // mirror gemini.ts unconditional-zero pattern
    model: (info.providerID && info.modelID) ? `${info.providerID}/${info.modelID}` : undefined,
    sessionId: typeof info.sessionID === 'string' ? info.sessionID : undefined,
    costUsd: typeof info.cost === 'number' ? info.cost : undefined,
    // B6: prefer session wall (Date.now - sessionStartMs); fall back to per-
    // message info.time delta only when caller didn't pass session start
    // (test paths). Per-message duration is 5-10× shorter than the session
    // wall and was misreported to the harness if used at session-level.
    durationMs: typeof sessionStartMs === 'number'
      ? Date.now() - sessionStartMs
      : (typeof info.time?.completed === 'number' && typeof info.time?.created === 'number')
        ? info.time.completed - info.time.created
        : undefined,
    stopReason: typeof info.finish === 'string' ? info.finish : undefined,
    serviceTier: typeof info.providerID === 'string' ? info.providerID : undefined,
    numTurns: 1,
    sessionLevel: true,
    messageId: undefined,  // spec §3 D4 table: mirror claude.ts which skips messageId for session-level
  }
}

/**
 * Classify a typed OpenCode SDK error (from session.error SSE events or transport throws)
 * into a typed AgentEvent. Switches on error.name from the OpenCode typed error union.
 *
 * D6 (spec §3): handles ProviderAuthError, MessageOutputLengthError, MessageAbortedError,
 * ApiError/APIError, UnknownError. Default fallthrough → unknown/non-retryable.
 *
 * Wire source: session.error.properties.error carries the typed error shape.
 * Exported for unit tests.
 */
export function classifyOpencodeTypedError(err: any): Extract<AgentEvent, { type: 'error' }> {
  const dataMessage = typeof err?.data?.message === 'string' ? err.data.message : undefined
  const errMessage = typeof err?.message === 'string' ? err.message : undefined
  const message = dataMessage ?? errMessage ?? 'unknown error'
  const lowerMessage = message.toLowerCase()

  if (lowerMessage.includes('model not found') || lowerMessage.includes('requested entity was not found')) {
    return { type: 'error', kind: 'model_not_found', message, retryable: false }
  }

  switch (err?.name) {
    case 'ProviderAuthError':
      return {
        type: 'error',
        kind: 'auth',
        message: err.data?.message ?? 'auth failed',
        retryable: false,
      }

    case 'MessageOutputLengthError':
      return {
        type: 'error',
        kind: 'context_overflow',
        message: 'output length exceeded',
        retryable: false,
      }

    case 'MessageAbortedError':
      // Non-local abort (server/provider): outer cancel handler catches local aborts
      // (ac.signal.aborted) and emits 'cancelled' before we reach session.error.
      return {
        type: 'error',
        kind: 'unknown',
        message: 'aborted by server: ' + (err.data?.message ?? 'aborted'),
        retryable: false,
      }

    case 'ApiError':
    case 'APIError': {
      const sc: number | undefined = err.statusCode ?? err.data?.statusCode
      const msg: string = err.data?.message ?? 'API error'

      if (sc === 401 || sc === 403) {
        return { type: 'error', kind: 'auth', message: msg, retryable: false }
      }

      if (sc === 429) {
        const header: string | undefined =
          err.responseHeaders?.['retry-after'] ??
          err.data?.responseHeaders?.['retry-after']
        const headerNum = header !== undefined ? Number(header) : NaN
        const retryAfterMs = !Number.isNaN(headerNum) ? headerNum * 1000 : 60_000
        return {
          type: 'error',
          kind: 'rate_limit',
          message: msg,
          retryable: err.data?.isRetryable ?? true,
          retryAfterMs,
        }
      }

      if (typeof sc === 'number' && sc >= 500) {
        return {
          type: 'error',
          kind: 'transient',
          message: msg,
          retryable: err.data?.isRetryable ?? true,
        }
      }

      return {
        type: 'error',
        kind: 'unknown',
        message: msg,
        retryable: err.data?.isRetryable ?? false,
      }
    }

    case 'UnknownError':
    default:
      // Fallback chain matches pre-PR translateEvent('session.error') safety:
      // err.data.message → err.message → 'unknown error'. Avoids
      // String(undefined)='undefined' and String({})='[object Object]' regressions.
      return {
        type: 'error',
        kind: 'unknown',
        message,
        retryable: false,
      }
  }
}

/**
 * Classify an SSE/transport error into a typed AgentEvent. Recognises HTTP
 * 401/403 (auth) and 429 / rate-limit / quota (rate_limit). Defaults to
 * unknown / non-retryable. Exported for unit tests.
 *
 * This is the fallback for untyped transport/fetch errors. Use
 * classifyOpencodeTypedError for SDK typed errors (error.name present).
 */
export function classifyOpencodeError(err: unknown): Extract<AgentEvent, { type: 'error' }> {
  const message = err instanceof Error ? err.message : String(err)
  const lower = message.toLowerCase()
  // Some SDK errors carry a numeric status field on the thrown object.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const status = typeof (err as any)?.status === 'number' ? (err as any).status : null

  if (lower.includes('model not found') || lower.includes('requested entity was not found')) {
    return { type: 'error', kind: 'model_not_found', message, retryable: false }
  }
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
  // B4: 5xx server errors are transient (parity with the typed-error path
  // and with claude.ts classify). Without this, untyped server-side fetch
  // errors fell through to `unknown / retryable: false` and the dispatch
  // layer never retried them.
  if (status !== null && status >= 500 && status < 600) {
    return { type: 'error', kind: 'transient', message, retryable: true }
  }
  return { type: 'error', kind: 'unknown', message, retryable: false }
}

/**
 * Translate a raw OpenCode SSE event into zero, one, or two AgentEvents.
 * Events for other sessions are filtered out (sessionID mismatch).
 *
 * D1 (spec §3): The per-session filter at evt?.properties?.sessionID !== sessionId
 * is CORRECT at runtime despite the type-def gap. @opencode-ai/sdk@1.14.31
 * dist/gen/types.gen.d.ts declares EventMessagePartUpdated.properties without a
 * top-level sessionID, but the wire denormalises sessionID onto every event's
 * properties root. Spike fixture 2026-05-09 line 3 confirms this empirically.
 * Do not change this filter.
 *
 * D2 (spec §3): message.updated → [] (drop). Usage is now session-level,
 * emitted from start() at session.idle via buildSessionUsageFromAssistantMessage.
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
  emittedTextByPartId?: Map<string, string>,
): AgentEvent[] {
  // D1: Strict per-session filter (fix-list opencode.ts:291). Events without a
  // sessionID could otherwise leak across sessions or pollute the JSONL of
  // arbitrary subagents. Server-level events with no session context are
  // dropped by design — handle them upstream if needed.
  // Wire reality: sessionID IS present on all session-scoped events at runtime
  // despite type-def gap. See spec §2 D1 + spike fixture 2026-05-09.
  if (evt?.properties?.sessionID !== sessionId) return []

  switch (evt?.type) {
    case 'message.part.updated': {
      const part = evt.properties?.part
      if (!part) return []
      if (part.type === 'reasoning') {
        const fullText = String(part.text ?? '')
        if (emittedTextByPartId) {
          const emitted = emittedTextByPartId.get(part.id) ?? ''
          if (fullText.startsWith(emitted)) {
            const delta = fullText.slice(emitted.length)
            if (delta.length > 0) {
              emittedTextByPartId.set(part.id, fullText)
              return [{ type: 'thought', text: delta }]
            }
            return []
          }
          emittedTextByPartId.set(part.id, fullText)
        }
        return [{ type: 'thought', text: fullText }]
      }
      if (part.type === 'text') {
        const fullText = String(part.text ?? '')
        if (emittedTextByPartId) {
          const emitted = emittedTextByPartId.get(part.id) ?? ''
          if (fullText.startsWith(emitted)) {
            const delta = fullText.slice(emitted.length)
            if (delta.length > 0) {
              emittedTextByPartId.set(part.id, fullText)
              return [{ type: 'message', text: delta }]
            }
            return []
          }
          emittedTextByPartId.set(part.id, fullText)
        }
        return [{ type: 'message', text: fullText }]
      }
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

    // D2: message.updated → drop entirely. Usage is now session-level, built
    // from lastAssistant in start() on session.idle. Per-message usage events
    // were emitted here before; that caused drift from claude.ts canonical shape
    // (multiple per-message events vs one sessionLevel:true terminal event).
    // TODO: surface delta as `message` events for streaming UX (see spec §7 D8)
    case 'message.updated':
      return []

    case 'session.idle':
      // translateEvent returns empty summary; start() replaces it with harvested text.
      return [{ type: 'done', summary: '' }]

    case 'session.error':
      // D6: Use typed error classifier for SDK error shapes (error.name present).
      // Falls back to simple unknown if no typed shape detected.
      return [classifyOpencodeTypedError(evt.properties?.error)]

    default:
      // TODO: surface delta as `message` events for streaming UX (see spec §7 D8)
      return []
  }
}

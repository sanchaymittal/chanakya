/**
 * Claude Code adapter — wraps @anthropic-ai/claude-agent-sdk in-process.
 * Auth: OAuth subscription auto-discovered from ~/.claude/. No API key.
 *
 * The SDK's `query()` returns an AsyncIterable<SDKMessage>. We translate
 * each SDKMessage into zero or more chanakya AgentEvents and yield them.
 */

import type {
  AgentAdapter,
  AgentAdapterStartArgs,
  AgentEvent,
} from '../adapter.js'
import type { AppliedSpec, SubagentSpec, SubagentPersona } from '../spec.js'

export interface ClaudeAdapterOptions {
  permissionMode?: 'default' | 'plan' | 'acceptEdits' | 'bypassPermissions'
}

// Default cnk worker subagent. Runs in subagent shape (not top-level) — the
// claude_code preset (~30-50K tok of skill catalog + hook plumbing + CC
// instructions) is replaced by this minimal task-focused prompt. Empirical
// r22-r24 evidence: cnk top-level cache_create 80-95K tok vs CC subagent
// total 79K tok, i.e. cnk's sysprompt overhead alone exceeded a CC subagent's
// entire run. Subagent shape closes that gap.
const CNK_AGENT_NAME = 'cnk-default'

const CNK_AGENT_PROMPT = `You are a cnk worker dispatched to complete one specific task in an isolated workspace.

Investigate with Read/Glob/Grep/Bash. Modify with Edit/Write. The Skill tool is available — invoke it when the task benefits from a known persona or methodology (systematic-debugging, test-driven-development, etc.).

Output exactly what the task brief asks for — no extra prose, no summaries, no memory writes. Do not write to ~/.claude/ or ~/.cnk/ paths.

When done, stop.`

interface ClaudePersonaPreset {
  tools: string[]
  defaultModel: string
  prompt: string
}

export const CLAUDE_PERSONA_PRESETS: Record<SubagentPersona, ClaudePersonaPreset> = {
  explorer: {
    tools: ['Read', 'Glob', 'Grep', 'Bash'],
    defaultModel: 'claude-haiku-4-5-20251001',
    prompt: 'You are a cnk explorer subagent: read-heavy codebase mapping. Investigate with Read/Glob/Grep/Bash. Do not edit files. Return a concise summary.',
  },
  reviewer: {
    tools: ['Read', 'Glob', 'Grep', 'Bash'],
    defaultModel: 'claude-sonnet-4-6',
    prompt: 'You are a cnk reviewer subagent: read-only critique. Do not edit files. Return findings with file:line references, then residual risks.',
  },
  planner: {
    tools: ['Read', 'Glob', 'Grep', 'Bash'],
    defaultModel: 'claude-sonnet-4-6',
    prompt: 'You are a cnk planner subagent: produce a step-by-step plan. Do not edit files.',
  },
  worker: {
    tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash', 'Skill'],
    defaultModel: 'claude-sonnet-4-6',
    prompt: CNK_AGENT_PROMPT,
  },
  custom: {
    tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash', 'Skill'],
    defaultModel: 'claude-sonnet-4-6',
    prompt: CNK_AGENT_PROMPT,
  },
}

/**
 * Pure fidelity report for the claude adapter. claude is on its own native
 * subagent mechanism, so persona/skills/context map at high fidelity; codex-only
 * cost knobs (ephemeral, maxConcurrency, maxDepth) are reported unsupported.
 */
export function buildClaudeAppliedSpec(spec: SubagentSpec | undefined): AppliedSpec {
  const persona = spec?.persona ?? 'worker'
  const preload = spec?.skills?.preload ?? []
  const hasContext = Boolean(spec?.projectContext?.contractText)
  const confMode = spec?.confinement?.mode ?? 'unconfined'
  const unsupported: string[] = []

  if (spec?.costBudget?.ephemeral) unsupported.push('costBudget.ephemeral')
  if (spec?.costBudget?.maxConcurrency !== undefined) unsupported.push('costBudget.maxConcurrency')
  if (spec?.costBudget?.maxDepth !== undefined) unsupported.push('costBudget.maxDepth')

  // ceiling: start at 1.0, subtract 0.1 per requested-but-unsupported dimension.
  const ceiling = Math.max(0, 1 - unsupported.length * 0.1)

  return {
    persona: { requested: spec?.persona, appliedAs: persona, fidelity: 'native' },
    projectContext: {
      method: hasContext ? 'prompt-prepend' : 'none',
      globalMemorySuppressed: spec?.projectContext?.loadGlobalUserMemory === false,
    },
    skills: { preloaded: preload, method: 'native-preload' },
    confinement: {
      mode: confMode,
      enforcedBy: confMode === 'unconfined' ? 'none' : 'permission-rules',
    },
    costBudget: {
      model: spec?.costBudget?.model,
      effort: spec?.costBudget?.effort,
      ephemeral: false,
    },
    ceiling,
    unsupported,
  }
}

/**
 * Build the options bag passed to sdk.query() (excluding abortController which
 * is a live object). Extracted for unit tests — callers should spread the result
 * and add `abortController` themselves.
 *
 * When `args.spec` is provided, persona/tools/prompt/skills/cost-budget/
 * project-context are derived from it. When absent, behavior is identical to
 * the previous version (backward-compat invariant).
 */
export function buildClaudeQueryOptions(
  opts: ClaudeAdapterOptions,
  args: Pick<AgentAdapterStartArgs, 'cwd' | 'model' | 'spec'>,
): {
  cwd: string
  model: string
  permissionMode: NonNullable<ClaudeAdapterOptions['permissionMode']>
  allowDangerouslySkipPermissions: boolean
  agent: string
  agents: Record<string, {
    description: string
    prompt: string
    tools: string[]
    permissionMode: NonNullable<ClaudeAdapterOptions['permissionMode']>
    skills?: string[]
    effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
    maxTurns?: number
  }>
  thinking: { type: 'disabled' }
  env: Record<string, string>
  settingSources?: ('user' | 'project' | 'local')[]
} {
  const mode = opts.permissionMode ?? 'bypassPermissions'
  const spec = args.spec
  const persona = spec?.persona ?? 'worker'
  const preset = CLAUDE_PERSONA_PRESETS[persona]

  // Prompt: explicit personaPrompt > preset prompt (preset for 'worker' === CNK_AGENT_PROMPT).
  // The project contract MUST be appended to the AGENT's own prompt — NOT via
  // top-level appendSystemPrompt, which is ignored in subagent (agent/agents) shape
  // so the contract would never reach the worker (verified by live parity probe).
  let prompt = spec?.personaPrompt ?? preset.prompt
  if (spec?.projectContext?.contractText) {
    prompt = `${prompt}\n\n# Project contract (AGENTS.md)\n${spec.projectContext.contractText}`
  }
  // Model: explicit costBudget.model > caller model > persona default.
  const model = spec?.costBudget?.model || args.model || preset.defaultModel
  // Tools: preset's tool set (worker/custom keep Edit/Write/Skill; explorer/reviewer/planner are read-only).
  const tools = [...preset.tools]

  const agentDef: {
    description: string
    prompt: string
    tools: string[]
    permissionMode: NonNullable<ClaudeAdapterOptions['permissionMode']>
    skills?: string[]
    effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
    maxTurns?: number
  } = {
    description: 'cnk worker — focused single-task subagent',
    prompt,
    tools,
    permissionMode: mode,
  }
  // Non-deprecated skills channel: preload full skill content via `skills`.
  if (spec?.skills?.preload && spec.skills.preload.length > 0) {
    agentDef.skills = [...spec.skills.preload]
  }
  if (spec?.costBudget?.effort) agentDef.effort = spec.costBudget.effort
  if (spec?.costBudget?.maxTurns !== undefined) agentDef.maxTurns = spec.costBudget.maxTurns

  const base = {
    cwd: args.cwd,
    model,
    permissionMode: mode,
    // Only skip permission prompts when bypassing all permissions.
    // Other modes (plan, acceptEdits, default) must NOT set this or they get
    // silently overridden to full-bypass.
    allowDangerouslySkipPermissions: mode === 'bypassPermissions',
    // Run main thread AS subagent shape via SDK's `agent` + `agents` options
    // (sdk.d.ts:1167+1183). Replaces the top-level claude_code preset
    // entirely — no SessionStart hook fire, no MEMORY.md autoload, no skill
    // catalog in sysprompt. The Skill tool stays in the allowlist so the
    // worker can fetch any skill on demand (matches CC Agent-tool subagent
    // behavior).
    agent: CNK_AGENT_NAME,
    agents: { [CNK_AGENT_NAME]: agentDef },
    // Disable adaptive thinking to match CC Agent-tool subagent setup
    // (which runs thinking-OFF by default — see r25 empirical: SDK `agent`
    // query option does NOT inherit that default, so we set it explicitly).
    thinking: { type: 'disabled' as const },
    // Force 5m prompt-cache tier on cnk worker. The bundled `claude` binary's
    // 1h-allowlist contains "sdk" — without this var, cnk worker gets the 1h
    // tier ($6/Mtok write) automatically. cnk runs are one-shot audits/impls
    // with no long reuse window, so paying the 1h premium is wasteful.
    // FORCE_PROMPT_CACHING_5M=1 pins to 5m tier ($3.75/Mtok). SDK option
    // `env` defaults to process.env, so spread preserves auth/HOME/PATH.
    //
    // L97 fix: filter undefined values before spread. `process.env` is typed
    // Record<string, string|undefined> — undefined values coerce to the literal
    // string "undefined" when serialized to subprocess env, corrupting variables
    // like PATH that may have been unset programmatically.
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
      ),
      FORCE_PROMPT_CACHING_5M: '1',
    },
  }

  // Suppress the operator's global ~/.claude/CLAUDE.md unless explicitly opted in.
  // (contractText is injected into the agent prompt above, not here — see note.)
  const out: typeof base & { settingSources?: ('user' | 'project' | 'local')[] } = { ...base }
  if (spec?.projectContext?.loadGlobalUserMemory === false) {
    out.settingSources = []
  }
  return out
}

const DEFAULT_MODELS = [
  'claude-haiku-4-5-20251001',
  'claude-sonnet-4-6',
  'claude-opus-4-6',
] as const

export class ClaudeAgentAdapter implements AgentAdapter {
  readonly name = 'claude-code' as const

  private _abort: AbortController | null = null

  constructor(private readonly _options: ClaudeAdapterOptions = {}) {}

  supportedModels(): readonly string[] {
    return DEFAULT_MODELS
  }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    this._abort = new AbortController()
    const ac = this._abort
    // L121 fix: pre-check already-aborted signal so we don't add a listener
    // that fires after the generator is torn down (listener leak). If the
    // caller's signal is already aborted, mirror that state immediately.
    if (args.signal?.aborted) {
      ac.abort()
    } else {
      args.signal?.addEventListener('abort', () => ac.abort(), { once: true })
    }

    yield { type: 'agent_init_started' }

    let q: AsyncIterable<unknown>
    const translator = makeClaudeTranslator()
    try {
      const sdk = await import('@anthropic-ai/claude-agent-sdk')
      q = sdk.query({
        prompt: args.intent,
        options: {
          ...buildClaudeQueryOptions(this._options, args),
          abortController: ac,
        },
      })
      yield { type: 'agent_init_ok' }
    } catch (err: unknown) {
      yield {
        type: 'agent_init_failed',
        reason: err instanceof Error ? err.message : String(err),
      }
      return
    }

    try {
      for await (const msg of q) {
        const evts = translator.translate(msg)
        // fix-list claude.ts:146 (CRIT, seen 4×): the abort path must not
        // discard a `result` SDKMessage already pulled from the queue. Yield
        // any usage events first so session-level cost telemetry survives
        // the cancellation; then surface the cancelled-error and exit.
        if (ac.signal.aborted) {
          for (const evt of evts) {
            if (evt.type === 'usage') yield evt
          }
          yield {
            type: 'error',
            kind: 'unknown',
            message: 'cancelled',
            retryable: false,
          }
          return
        }
        for (const evt of evts) {
          if (evt.type === 'done' || evt.type === 'error') {
            yield evt
            return
          }
          yield evt
        }
      }
      // L171 fix: natural drain after abort yields cancelled-error, not done.
      // The SDK may exhaust the iterator gracefully on abort rather than throw,
      // leaving ac.signal.aborted=true at loop exit. Treat this as cancellation.
      if (ac.signal.aborted) {
        yield {
          type: 'error',
          kind: 'unknown',
          message: 'cancelled',
          retryable: false,
        }
        return
      }
      yield { type: 'done', summary: translator.getState().lastAssistantText }
    } catch (err: unknown) {
      // L175 fix: if the SDK throws because of abort (AbortError or similar),
      // pre-check ac.signal.aborted and surface cancelled-error directly.
      // classifyClaudeError has no abort context and would classify this as
      // 'unknown' with the wrong message.
      if (ac.signal.aborted) {
        yield {
          type: 'error',
          kind: 'unknown',
          message: 'cancelled',
          retryable: false,
        }
        return
      }
      // fix-list claude.ts:164 — classify the thrown error so the fallback
      // ladder can retry rate_limit / transient classes correctly.
      yield classifyClaudeError(err)
    }
  }

  async cancel(): Promise<void> {
    this._abort?.abort()
  }

  planSpec(spec: SubagentSpec | undefined, _args: AgentAdapterStartArgs): AppliedSpec {
    return buildClaudeAppliedSpec(spec)
  }
}

/**
 * Internal translator state. Carried across translate() calls within one
 * session so assistant text accumulator are visible to the
 * terminal `result` event handler.
 */
export interface TranslatorState {
  lastAssistantText: string
}

/**
 * Stateful translator factory. Closure state carries last-assistant text
 * across translate() calls so terminal `result` events can synthesize a
 * populated `done.summary`.
 */
export function makeClaudeTranslator(): {
  translate: (msg: unknown) => AgentEvent[]
  getState: () => Readonly<TranslatorState>
} {
  const state: TranslatorState = { lastAssistantText: '' }

  return {
    getState: () => ({ ...state }),
    translate: (msg: unknown): AgentEvent[] => {
      if (!msg || typeof msg !== 'object') return []
      const m = msg as Record<string, unknown>
      if (typeof m.type !== 'string') return []

      if (m.type === 'assistant') {
        const events: AgentEvent[] = []
        if (typeof m.error === 'string') {
          events.push(translateAssistantError(m.error))
          return events
        }
        const betaMsg = m.message as Record<string, unknown> | undefined
        if (!betaMsg) return []

        const content = (betaMsg.content as unknown[]) ?? []
        for (const block of content) {
          if (!block || typeof block !== 'object') continue
          const b = block as Record<string, unknown>
          if (b.type === 'text') {
            const text = String(b.text ?? '')
            if (text) {
              state.lastAssistantText += text
              events.push({ type: 'message', text })
            }
          } else if (b.type === 'tool_use' || b.type === 'mcp_tool_use') {
            events.push({
              type: 'tool_call',
              name: String(b.name ?? ''),
              args: (b.input as Record<string, unknown>) ?? {},
              callId: String(b.id ?? ''),
            })
          }
        }
        return events
      }

      if (m.type === 'user') {
        const events: AgentEvent[] = []
        const userMsg = m.message as Record<string, unknown> | undefined
        const content = ((userMsg?.content ?? m.content) as unknown[]) ?? []
        for (const block of content) {
          if (!block || typeof block !== 'object') continue
          const b = block as Record<string, unknown>
          if (b.type === 'text') {
            const text = String(b.text ?? '')
            if (text) events.push({ type: 'message', text })
          } else if (b.type === 'tool_result') {
            events.push({
              type: 'tool_result',
              callId: String(b.tool_use_id ?? ''),
              result: b.content,
              isError: b.is_error === true,
            })
          }
        }
        return events
      }

      if (m.type === 'result') {
        const events: AgentEvent[] = []
        const usageEvt = buildSessionUsageFromResult(m)
        if (usageEvt) events.push(usageEvt)
        const subtype = typeof m.subtype === 'string' ? m.subtype : ''
        if (subtype === 'error_max_turns') {
          events.push({
            type: 'error',
            kind: 'context_overflow',
            message: subtype,
            retryable: false,
          })
        } else if (subtype.startsWith('error_')) {
          events.push({
            type: 'error',
            kind: 'unknown',
            message: subtype,
            retryable: false,
          })
        } else {
          events.push({ type: 'done', summary: state.lastAssistantText || String(m.result ?? '') })
        }
        return events
      }

      if (m.type === 'auth_status') {
        if (m.isAuthenticating === true) {
          return [{ type: 'thought', text: 'Authenticating...' }]
        }
        return []
      }

      return []
    },
  }
}

export function translateSDKMessage(msg: unknown): AgentEvent[] {
  return makeClaudeTranslator().translate(msg)
}

/**
 * Build a session-level `usage` AgentEvent from a `result` SDKMessage.
 * Returns null if `result.usage` is absent.
 *
 * `result.modelUsage` is keyed by model name; pick the first entry for
 * cost + model fields. (Multi-model fallback within one session is rare;
 * the first-seen model is typically the only one.)
 */
function buildSessionUsageFromResult(m: Record<string, unknown>): AgentEvent | null {
  const usage = m.usage as Record<string, unknown> | undefined
  if (!usage) return null
  const cc = (usage.cache_creation as Record<string, unknown> | undefined) ?? undefined
  const modelUsage = m.modelUsage as Record<string, Record<string, unknown>> | undefined
  const firstModel = modelUsage ? Object.keys(modelUsage)[0] : undefined
  const mu = firstModel && modelUsage ? modelUsage[firstModel] : undefined
  return {
    type: 'usage',
    sessionLevel: true,
    inputTokens: Number(usage.input_tokens ?? 0),
    outputTokens: Number(usage.output_tokens ?? 0),
    cachedTokens: Number(usage.cache_read_input_tokens ?? 0),
    cacheCreationInputTokens: Number(usage.cache_creation_input_tokens ?? 0),
    ephemeral5mInputTokens: cc ? Number(cc.ephemeral_5m_input_tokens ?? 0) : 0,
    ephemeral1hInputTokens: cc ? Number(cc.ephemeral_1h_input_tokens ?? 0) : 0,
    model: firstModel ?? undefined,
    sessionId: typeof m.session_id === 'string' ? m.session_id : undefined,
    costUsd: typeof m.total_cost_usd === 'number' ? m.total_cost_usd : (mu && typeof mu.costUSD === 'number' ? mu.costUSD : undefined),
    durationMs: typeof m.duration_ms === 'number' ? m.duration_ms : undefined,
    durationApiMs: typeof m.duration_api_ms === 'number' ? m.duration_api_ms : undefined,
    numTurns: typeof m.num_turns === 'number' ? m.num_turns : undefined,
    serviceTier: typeof usage.service_tier === 'string' ? usage.service_tier : undefined,
    speed: typeof usage.speed === 'string' ? usage.speed : undefined,
    serverToolUse: usage.server_tool_use as { web_search_requests?: number; web_fetch_requests?: number } | undefined,
    stopReason: typeof m.stop_reason === 'string' ? m.stop_reason : undefined,
  }
}

/**
 * Classify a thrown SDK / transport error into a typed AgentEvent. Patterns:
 * 401/403/unauthorized → auth; 429/rate-limit/quota → rate_limit; 5xx → transient.
 * Default → unknown. Exported for unit tests (fix-list claude.ts:164).
 */
export function classifyClaudeError(err: unknown): Extract<AgentEvent, { type: 'error' }> {
  const message = err instanceof Error ? err.message : String(err)
  const lower = message.toLowerCase()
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
  if ((typeof status === 'number' && status >= 500) || /\b5\d{2}\b/.test(message)) {
    return { type: 'error', kind: 'transient', message, retryable: true }
  }
  return { type: 'error', kind: 'unknown', message, retryable: false }
}

function translateAssistantError(error: string): AgentEvent {
  switch (error) {
    case 'authentication_failed':
    case 'oauth_org_not_allowed':
    case 'billing_error':
      return { type: 'error', kind: 'auth', message: error, retryable: false }
    case 'rate_limit':
      return {
        type: 'error',
        kind: 'rate_limit',
        message: error,
        retryable: true,
        retryAfterMs: 60_000,
      }
    case 'server_error':
      return { type: 'error', kind: 'transient', message: error, retryable: true }
    case 'max_output_tokens':
      return {
        type: 'error',
        kind: 'context_overflow',
        message: error,
        retryable: false,
      }
    default:
      return { type: 'error', kind: 'unknown', message: error, retryable: false }
  }
}

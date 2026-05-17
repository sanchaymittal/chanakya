/**
 * Pure-function tests for translateSDKMessage and buildClaudeQueryOptions.
 * No SDK call, no spawn.
 */

import { describe, expect, it } from 'vitest'
import {
  translateSDKMessage,
  buildClaudeQueryOptions,
  classifyClaudeError,
} from '../src/adapters/claude.js'

describe('translateSDKMessage — user message / tool_result blocks', () => {
  it('single tool_result block → one cnk tool_result event', () => {
    const msg = {
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call_abc123',
            content: 'ls output here',
            is_error: false,
          },
        ],
      },
    }
    const events = translateSDKMessage(msg)
    expect(events).toHaveLength(1)
    expect(events[0]).toEqual({
      type: 'tool_result',
      callId: 'call_abc123',
      result: 'ls output here',
      isError: false,
    })
  })

  it('multi-block user message (text + tool_result + tool_result) → 3 ordered events', () => {
    const msg = {
      type: 'user',
      message: {
        content: [
          {
            type: 'text',
            text: 'here are the results',
          },
          {
            type: 'tool_result',
            tool_use_id: 'call_111',
            content: 'result one',
            is_error: false,
          },
          {
            type: 'tool_result',
            tool_use_id: 'call_222',
            content: 'result two',
            is_error: false,
          },
        ],
      },
    }
    const events = translateSDKMessage(msg)
    expect(events).toHaveLength(3)
    expect(events[0]).toEqual({ type: 'message', text: 'here are the results' })
    expect(events[1]).toEqual({
      type: 'tool_result',
      callId: 'call_111',
      result: 'result one',
      isError: false,
    })
    expect(events[2]).toEqual({
      type: 'tool_result',
      callId: 'call_222',
      result: 'result two',
      isError: false,
    })
  })

  it('is_error: true block → isError: true in emitted event', () => {
    const msg = {
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call_err',
            content: 'command not found',
            is_error: true,
          },
        ],
      },
    }
    const events = translateSDKMessage(msg)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: 'tool_result',
      callId: 'call_err',
      isError: true,
    })
  })

  it('tool_result block with array content → result is the array', () => {
    const contentArray = [{ type: 'text', text: 'output line 1' }]
    const msg = {
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call_arr',
            content: contentArray,
            is_error: false,
          },
        ],
      },
    }
    const events = translateSDKMessage(msg)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: 'tool_result',
      callId: 'call_arr',
      result: contentArray,
      isError: false,
    })
  })
})

// ── buildClaudeQueryOptions — permissionMode plumbing ───────────────────────

describe('buildClaudeQueryOptions — permissionMode', () => {
  const baseArgs = { cwd: '/tmp/test', model: undefined as string | undefined }

  it('opts unset → bypassPermissions + allowDangerouslySkipPermissions true (regression guard)', () => {
    const result = buildClaudeQueryOptions({}, baseArgs)
    expect(result.permissionMode).toBe('bypassPermissions')
    expect(result.allowDangerouslySkipPermissions).toBe(true)
  })

  it('opts.permissionMode=bypassPermissions → allowDangerouslySkipPermissions true', () => {
    const result = buildClaudeQueryOptions({ permissionMode: 'bypassPermissions' }, baseArgs)
    expect(result.permissionMode).toBe('bypassPermissions')
    expect(result.allowDangerouslySkipPermissions).toBe(true)
  })

  it('opts.permissionMode=plan → permissionMode plan, allowDangerouslySkipPermissions false', () => {
    const result = buildClaudeQueryOptions({ permissionMode: 'plan' }, baseArgs)
    expect(result.permissionMode).toBe('plan')
    expect(result.allowDangerouslySkipPermissions).toBe(false)
  })

  it('opts.permissionMode=acceptEdits → permissionMode acceptEdits, allowDangerouslySkipPermissions false', () => {
    const result = buildClaudeQueryOptions({ permissionMode: 'acceptEdits' }, baseArgs)
    expect(result.permissionMode).toBe('acceptEdits')
    expect(result.allowDangerouslySkipPermissions).toBe(false)
  })

  it('opts.permissionMode=default → permissionMode default, allowDangerouslySkipPermissions false', () => {
    const result = buildClaudeQueryOptions({ permissionMode: 'default' }, baseArgs)
    expect(result.permissionMode).toBe('default')
    expect(result.allowDangerouslySkipPermissions).toBe(false)
  })

  it('cwd and model forwarded from args', () => {
    const result = buildClaudeQueryOptions({}, { cwd: '/my/dir', model: 'claude-haiku-4-5-20251001' })
    expect(result.cwd).toBe('/my/dir')
    expect(result.model).toBe('claude-haiku-4-5-20251001')
  })

  it('model defaults to claude-sonnet-4-6 when args.model undefined', () => {
    const result = buildClaudeQueryOptions({}, { cwd: '/tmp', model: undefined })
    expect(result.model).toBe('claude-sonnet-4-6')
  })

  it('agent + agents → run main thread AS cnk-default subagent (no claude_code preset)', () => {
    const result = buildClaudeQueryOptions({}, baseArgs)
    expect(result.agent).toBe('cnk-default')
    expect(result.agents['cnk-default']).toBeDefined()
    expect(result.agents['cnk-default'].description).toMatch(/cnk worker/)
    expect(result.agents['cnk-default'].prompt).toMatch(/cnk worker/)
    expect(result.agents['cnk-default'].tools).toContain('Skill')
    expect(result.agents['cnk-default'].tools).toContain('Read')
    expect(result.agents['cnk-default'].tools).toContain('Bash')
    // No claude_code preset — subagent shape replaces it
    expect((result as unknown as { systemPrompt?: unknown }).systemPrompt).toBeUndefined()
  })

  it('agents.cnk-default.permissionMode → matches query-level permissionMode', () => {
    const bypass = buildClaudeQueryOptions({ permissionMode: 'bypassPermissions' }, baseArgs)
    expect(bypass.agents['cnk-default'].permissionMode).toBe('bypassPermissions')

    const plan = buildClaudeQueryOptions({ permissionMode: 'plan' }, baseArgs)
    expect(plan.agents['cnk-default'].permissionMode).toBe('plan')
  })

  it('thinking → { type: "disabled" } (match CC Agent-tool subagent thinking-OFF default)', () => {
    const result = buildClaudeQueryOptions({}, baseArgs)
    expect(result.thinking).toEqual({ type: 'disabled' })
  })

  it('env → FORCE_PROMPT_CACHING_5M=1 (force 5m cache tier, save 1h premium)', () => {
    const result = buildClaudeQueryOptions({}, baseArgs)
    expect(result.env.FORCE_PROMPT_CACHING_5M).toBe('1')
  })

  it('env → preserves process.env (auth/HOME/PATH inherited via spread)', () => {
    // Set a sentinel on process.env to verify spread copies it through.
    const sentinel = '__cnk_env_spread_sentinel__'
    process.env[sentinel] = 'preserved'
    try {
      const result = buildClaudeQueryOptions({}, baseArgs)
      expect(result.env[sentinel]).toBe('preserved')
    } finally {
      delete process.env[sentinel]
    }
  })
})

// ── translateSDKMessage — usage emit comes from `result` only ───────────────
// Per-msg `assistant` SDKMessage usage is unreliable (Anthropic streaming
// chunks each carry partial output_tokens; the SDK does not aggregate onto
// the final emit). Authoritative session totals land on `result`.

describe('translateSDKMessage — assistant emits NO usage event', () => {
  it('assistant w/ usage and content emits message + tool_call but NO usage', () => {
    const msg = {
      type: 'assistant',
      message: {
        id: 'msg_01abc',
        model: 'claude-sonnet-4-6',
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 12,
          output_tokens: 100,
          cache_read_input_tokens: 50_000,
          cache_creation_input_tokens: 8000,
          cache_creation: {
            ephemeral_5m_input_tokens: 6000,
            ephemeral_1h_input_tokens: 2000,
          },
          service_tier: 'standard',
        },
        content: [
          { type: 'text', text: 'hello' },
          { type: 'tool_use', name: 'Read', input: { file_path: '/x' }, id: 'call_1' },
        ],
      },
    }
    const events = translateSDKMessage(msg)
    expect(events.filter((e) => e.type === 'usage')).toHaveLength(0)
    expect(events.filter((e) => e.type === 'message')).toHaveLength(1)
    expect(events.filter((e) => e.type === 'tool_call')).toHaveLength(1)
  })

  it('assistant message_start (output_tokens=0, stop_reason=null) emits no usage either', () => {
    const msg = {
      type: 'assistant',
      message: {
        id: 'msg_01start',
        model: 'claude-sonnet-4-6',
        stop_reason: null,
        usage: { input_tokens: 3, output_tokens: 0 },
        content: [],
      },
    }
    const events = translateSDKMessage(msg)
    expect(events.filter((e) => e.type === 'usage')).toHaveLength(0)
  })
})

describe('translateSDKMessage — result emits ONE session-level usage + done', () => {
  it('result w/ usage emits session-level usage event THEN done, in order', () => {
    const msg = {
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 6254,
      duration_api_ms: 5701,
      num_turns: 2,
      total_cost_usd: 0.0848,
      session_id: 'sess_xyz',
      result: 'final summary text',
      stop_reason: 'end_turn',
      usage: {
        input_tokens: 4,
        output_tokens: 187,
        cache_read_input_tokens: 40_839,
        cache_creation_input_tokens: 18_605,
        cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 18_605 },
        service_tier: 'standard',
        speed: 'standard',
      },
      modelUsage: {
        'claude-sonnet-4-6': {
          inputTokens: 4,
          outputTokens: 187,
          cacheReadInputTokens: 40_839,
          cacheCreationInputTokens: 18_605,
          costUSD: 0.0848,
        },
      },
    }
    const events = translateSDKMessage(msg)
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({
      type: 'usage',
      sessionLevel: true,
      sessionId: 'sess_xyz',
      model: 'claude-sonnet-4-6',
      inputTokens: 4,
      outputTokens: 187,
      cachedTokens: 40_839,
      cacheCreationInputTokens: 18_605,
      ephemeral5mInputTokens: 0,
      ephemeral1hInputTokens: 18_605,
      costUsd: 0.0848,
      durationMs: 6254,
      durationApiMs: 5701,
      numTurns: 2,
      serviceTier: 'standard',
      speed: 'standard',
      stopReason: 'end_turn',
    })
    expect(events[1]).toEqual({ type: 'done', summary: 'final summary text' })
  })

  it('result w/o usage emits done only', () => {
    const msg = { type: 'result', result: 'done' }
    const events = translateSDKMessage(msg)
    expect(events).toHaveLength(1)
    expect(events[0]).toEqual({ type: 'done', summary: 'done' })
  })

  it('result falls back to modelUsage.costUSD when total_cost_usd missing', () => {
    const msg = {
      type: 'result',
      result: '',
      usage: { input_tokens: 1, output_tokens: 10 },
      modelUsage: { 'claude-haiku-4-5-20251001': { costUSD: 0.001 } },
    }
    const events = translateSDKMessage(msg)
    const usage = events.find((e) => e.type === 'usage') as { costUsd?: number } | undefined
    expect(usage?.costUsd).toBe(0.001)
  })

  // ── fix-list claude.ts:245 — result subtype error_* → error not done ──
  it('result subtype=error_max_turns → usage + error (not done)', () => {
    const msg = {
      type: 'result',
      subtype: 'error_max_turns',
      result: '',
      usage: { input_tokens: 1, output_tokens: 1 },
    }
    const events = translateSDKMessage(msg)
    const terminal = events[events.length - 1]
    expect(terminal).toMatchObject({
      type: 'error',
      kind: 'context_overflow',
      retryable: false,
    })
  })

  it('result subtype=error_during_execution → usage + error', () => {
    const msg = {
      type: 'result',
      subtype: 'error_during_execution',
      result: '',
      usage: { input_tokens: 1, output_tokens: 1 },
    }
    const events = translateSDKMessage(msg)
    const terminal = events[events.length - 1]
    expect(terminal).toMatchObject({ type: 'error', retryable: false })
  })
})

// ── classifyClaudeError — fix-list claude.ts:164 ──────────────────────────

describe('classifyClaudeError — typed error classification', () => {
  it('rate-limit phrase → rate_limit, retryable, retryAfterMs set', () => {
    const out = classifyClaudeError(new Error('429 rate limit'))
    expect(out).toMatchObject({ kind: 'rate_limit', retryable: true })
    expect(out.retryAfterMs).toBeGreaterThan(0)
  })

  it('unauthorized phrase → auth, not retryable', () => {
    expect(classifyClaudeError(new Error('Unauthorized'))).toMatchObject({
      kind: 'auth',
      retryable: false,
    })
  })

  it('5xx server message → transient, retryable', () => {
    expect(classifyClaudeError(new Error('500 Internal Server Error'))).toMatchObject({
      kind: 'transient',
      retryable: true,
    })
  })

  it('default → unknown, not retryable', () => {
    expect(classifyClaudeError(new Error('boom'))).toMatchObject({
      kind: 'unknown',
      retryable: false,
    })
  })

  // L175 fix: aborted throw → cancelled-error, not classifyClaudeError result
  it('AbortError thrown while ac.signal.aborted → kind=unknown message=cancelled', () => {
    // classifyClaudeError receives an AbortError; without abort-pre-check it
    // falls through to unknown. The adapter must short-circuit BEFORE calling
    // classifyClaudeError when ac.signal.aborted.
    // This test validates classifyClaudeError still returns unknown for
    // AbortError (it should — the fix is in start(), not classifyClaudeError).
    const abortErr = new DOMException('The user aborted a request.', 'AbortError')
    const out = classifyClaudeError(abortErr)
    // classifyClaudeError itself doesn't know about abort — that's fine.
    // The adapter layer must check ac.signal.aborted before calling it.
    expect(out.type).toBe('error')
    // Doesn't matter what kind; adapter should never reach here if aborted.
    // This test documents current classifyClaudeError behavior as baseline.
    expect(out.kind).toBe('unknown')
  })
})

// ── buildClaudeQueryOptions — env undefined filtering (L97 CRIT) ─────────────

describe('buildClaudeQueryOptions — env undefined key filtering', () => {
  const baseArgs = { cwd: '/tmp/test', model: undefined as string | undefined }

  // SKIP: Node's process.env Proxy coerces `undefined` to the literal string
  // "undefined" on assignment, so we can't simulate an actual undefined value
  // through process.env. The L97 filter guards against `Record<string, string|undefined>`
  // shapes from non-process.env sources (e.g. custom env objects). The fix is
  // defensively correct but unreachable via process.env mutation in this test.
  it.skip('undefined process.env values are stripped from result.env', () => {
    const sentinel = '__cnk_undef_sentinel__'
    ;(process.env as Record<string, string | undefined>)[sentinel] = undefined
    try {
      const result = buildClaudeQueryOptions({}, baseArgs)
      expect(Object.prototype.hasOwnProperty.call(result.env, sentinel)).toBe(false)
      expect(result.env[sentinel]).toBeUndefined()
    } finally {
      delete process.env[sentinel]
    }
  })

  it('FORCE_PROMPT_CACHING_5M still present after filtering', () => {
    const result = buildClaudeQueryOptions({}, baseArgs)
    expect(result.env['FORCE_PROMPT_CACHING_5M']).toBe('1')
  })

  it('defined string env vars survive filtering', () => {
    const sentinel = '__cnk_defined_sentinel__'
    process.env[sentinel] = 'hello'
    try {
      const result = buildClaudeQueryOptions({}, baseArgs)
      expect(result.env[sentinel]).toBe('hello')
    } finally {
      delete process.env[sentinel]
    }
  })
})

// ClaudeAgentAdapter.start abort-path integration tests live in
// claude-adapter-abort.test.ts (requires vi.mock hoisting for dynamic import).

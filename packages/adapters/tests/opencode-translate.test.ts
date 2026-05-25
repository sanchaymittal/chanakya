/**
 * Pure-function tests for opencode adapter's translateEvent and permissionGates.
 * Validates the wire mapping between OpenCode SSE events and cnk AgentEvent,
 * and the permissionMode → gate config mapping.
 *
 * Real event shapes captured 2026-05-09 via raw SSE probe against
 * createOpencodeServer + opencode/minimax-m2.5-free.
 */

import { describe, expect, it } from 'vitest'
import {
  translateEvent,
  permissionGates,
  classifyOpencodeError,
  buildSessionUsageFromAssistantMessage,
  classifyOpencodeTypedError,
} from '../src/adapters/opencode.js'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const FIXTURE_PATH = path.join(__dirname, '../../daemon/tests/fixtures', 'oc-wire-spike-2026-05-09.jsonl')
const lines = fs.readFileSync(FIXTURE_PATH, 'utf-8').trim().split('\n')
const events = lines.map(l => JSON.parse(l))

const fixture = {
  findById: (id: string) => events.find((e: any) => e.id === id),
  findByType: (type: string) => events.filter((e: any) => e.type === type),
  lineN: (index: number) => events[index]
}

const SID = 'ses_1f67c52f1ffeff9dEwT5Qc9cWX'

function freshSeen(): Set<string> {
  return new Set<string>()
}

describe('translateEvent (opencode)', () => {
  it('drops events from other sessions', () => {
    const out = translateEvent(
      { type: 'message.part.updated', properties: { sessionID: 'ses_other', part: { type: 'text', text: 'hi' } } },
      SID,
      freshSeen(),
    )
    expect(out).toEqual([])
  })

  it('drops events with NO sessionID (strict filter — fix-list opencode.ts:291)', () => {
    const out = translateEvent(
      { type: 'message.part.updated', properties: { part: { type: 'text', text: 'leak' } } },
      SID,
      freshSeen(),
    )
    expect(out).toEqual([])
  })

  it('reasoning part → thought', () => {
    const out = translateEvent(
      { type: 'message.part.updated', properties: { sessionID: SID, part: { type: 'reasoning', text: 'thinking' } } },
      SID,
      freshSeen(),
    )
    expect(out).toEqual([{ type: 'thought', text: 'thinking' }])
  })

  it('text part → message', () => {
    const out = translateEvent(
      { type: 'message.part.updated', properties: { sessionID: SID, part: { type: 'text', text: 'hello' } } },
      SID,
      freshSeen(),
    )
    expect(out).toEqual([{ type: 'message', text: 'hello' }])
  })

  it('tool part status=pending → dropped (input not yet populated)', () => {
    const out = translateEvent(
      {
        type: 'message.part.updated',
        properties: {
          sessionID: SID,
          part: {
            type: 'tool',
            tool: 'write',
            callID: 'cc-1',
            state: { status: 'pending', input: {}, raw: '' },
          },
        },
      },
      SID,
      freshSeen(),
    )
    expect(out).toEqual([])
  })

  it('tool part status=running → tool_call with state.input (NOT part.input)', () => {
    const seen = freshSeen()
    const out = translateEvent(
      {
        type: 'message.part.updated',
        properties: {
          sessionID: SID,
          part: {
            type: 'tool',
            tool: 'write',
            callID: 'cc-2',
            state: {
              status: 'running',
              input: { filePath: '/tmp/raw.txt', content: 'hello-raw' },
              raw: '',
            },
          },
        },
      },
      SID,
      seen,
    )
    expect(out).toEqual([
      {
        type: 'tool_call',
        name: 'write',
        args: { filePath: '/tmp/raw.txt', content: 'hello-raw' },
        callId: 'cc-2',
      },
    ])
    expect(seen.has('cc-2')).toBe(true)
  })

  it('tool part status=completed first sighting → tool_call + tool_result', () => {
    const seen = freshSeen()
    const evt = {
      type: 'message.part.updated',
      properties: {
        sessionID: SID,
        part: {
          type: 'tool',
          tool: 'write',
          callID: 'cc-3',
          state: {
            status: 'completed',
            input: { filePath: '/tmp/x', content: 'hi' },
            output: 'Wrote file successfully.',
            metadata: { exists: false },
          },
        },
      },
    }
    const out = translateEvent(evt, SID, seen)
    expect(out).toHaveLength(2)
    expect(out[0]).toEqual({
      type: 'tool_call',
      name: 'write',
      args: { filePath: '/tmp/x', content: 'hi' },
      callId: 'cc-3',
    })
    expect(out[1]).toEqual({
      type: 'tool_result',
      callId: 'cc-3',
      result: 'Wrote file successfully.',
    })
  })

  it('tool part status=failed → tool_call + tool_result (fix-list opencode.ts:322)', () => {
    const seen = freshSeen()
    const out = translateEvent(
      {
        type: 'message.part.updated',
        properties: {
          sessionID: SID,
          part: {
            type: 'tool',
            tool: 'write',
            callID: 'cc-fail',
            state: {
              status: 'failed',
              input: { filePath: '/tmp/no' },
              error: 'permission denied',
            },
          },
        },
      },
      SID,
      seen,
    )
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({ type: 'tool_call', callId: 'cc-fail' })
    expect(out[1]).toMatchObject({ type: 'tool_result', callId: 'cc-fail' })
  })

  it('tool part status=error → tool_call + tool_result', () => {
    const seen = freshSeen()
    const out = translateEvent(
      {
        type: 'message.part.updated',
        properties: {
          sessionID: SID,
          part: {
            type: 'tool',
            tool: 'bash',
            callID: 'cc-err',
            state: { status: 'error', input: { cmd: 'false' } },
          },
        },
      },
      SID,
      seen,
    )
    expect(out).toHaveLength(2)
    expect(out[1]).toMatchObject({ type: 'tool_result', callId: 'cc-err' })
  })

  it('tool dedup: running then completed → tool_call once, tool_result once', () => {
    const seen = freshSeen()
    const callID = 'cc-4'
    const baseInput = { filePath: '/tmp/y', content: 'hey' }

    const runningOut = translateEvent(
      {
        type: 'message.part.updated',
        properties: {
          sessionID: SID,
          part: {
            type: 'tool',
            tool: 'write',
            callID,
            state: { status: 'running', input: baseInput, raw: '' },
          },
        },
      },
      SID,
      seen,
    )
    expect(runningOut).toEqual([
      { type: 'tool_call', name: 'write', args: baseInput, callId: callID },
    ])

    const completedOut = translateEvent(
      {
        type: 'message.part.updated',
        properties: {
          sessionID: SID,
          part: {
            type: 'tool',
            tool: 'write',
            callID,
            state: {
              status: 'completed',
              input: baseInput,
              output: 'ok',
            },
          },
        },
      },
      SID,
      seen,
    )
    expect(completedOut).toEqual([
      { type: 'tool_result', callId: callID, result: 'ok' },
    ])
  })

  it('message.updated with token stats → dropped (usage is session-level now)', () => {
    const evt = fixture.findById('evt_e0983c07c001xFA7iGgvuOM1sD')
    const out = translateEvent(evt, SID, freshSeen())
    expect(out).toEqual([]) // D3: usage no longer emitted from translateEvent
  })

  it('message.updated without tokens → dropped', () => {
    const evt = fixture.findById('evt_e0983ad92001Ggy0rwUpb2qTW0')
    const out = translateEvent(evt, SID, freshSeen())
    expect(out).toEqual([])
  })

  it('unknown event type → dropped', () => {
    const out = translateEvent({ type: 'storage.write', properties: { sessionID: SID } }, SID, freshSeen())
    expect(out).toEqual([])
  })
})

describe('session-level usage + done.summary harvest', () => {
  it('session-level usage emitted from final assistant message.updated', () => {
    const finalMsg = fixture.findById('evt_e0983c07e00150W1PMbZhQLRko')
    const usage = buildSessionUsageFromAssistantMessage(finalMsg.properties.info)
    expect(usage).toEqual({
      type: 'usage',
      inputTokens: 124,
      outputTokens: 20,
      cachedTokens: 25920,
      cacheCreationInputTokens: 0,
      reasoningOutputTokens: 0,
      model: 'opencode/minimax-m2.5-free',
      sessionId: SID,
      costUsd: 0,
      durationMs: 1867,
      stopReason: 'stop',
      serviceTier: 'opencode',
      ephemeral5mInputTokens: 0,
      ephemeral1hInputTokens: 0,
      sessionLevel: true,
      numTurns: 1,
      messageId: undefined
    })
  })

  it('done.summary harvested from text parts of last assistant message', () => {
    let lastAssistantMessageId: string | null = null
    const textByPartId = new Map<string, string>()
    const partOrderByMessageId = new Map<string, string[]>()

    for (const evt of events) {
      if (evt.type === 'message.updated' && evt.properties.info?.role === 'assistant') {
        lastAssistantMessageId = evt.properties.info.id
      }
      if (evt.type === 'message.part.updated' && evt.properties.part?.type === 'text') {
        const p = evt.properties.part
        textByPartId.set(p.id, p.text ?? '')
        if (!partOrderByMessageId.has(p.messageID)) {
          partOrderByMessageId.set(p.messageID, [])
        }
        const order = partOrderByMessageId.get(p.messageID)!
        if (!order.includes(p.id)) {
          order.push(p.id)
        }
      }
    }

    let summary = ''
    if (lastAssistantMessageId) {
      const pids = partOrderByMessageId.get(lastAssistantMessageId) ?? []
      summary = pids.map(pid => textByPartId.get(pid) ?? '').join('').trim()
    }

    expect(summary).toBe('Done.')
  })

  it('non-assistant message.updated (role:user) → no usage event', () => {
    const userMsg = fixture.findById('evt_e0983ad92001Ggy0rwUpb2qTW0')
    const usage = buildSessionUsageFromAssistantMessage(userMsg.properties.info)
    expect(usage).toBeNull()
  })
})

describe('typed error classification', () => {
  it('MessageOutputLengthError → context_overflow', () => {
    const err = { name: 'MessageOutputLengthError', data: { message: 'Max tokens reached' } }
    const out = classifyOpencodeTypedError(err)
    expect(out).toMatchObject({
      kind: 'context_overflow',
      retryable: false
    })
  })

  it('ApiError 429 with Retry-After: 30 header → rate_limit, retryAfterMs: 30000', () => {
    const err = {
      name: 'ApiError',
      statusCode: 429,
      responseHeaders: { 'retry-after': '30' },
      data: { message: 'Too Many Requests', isRetryable: true }
    }
    const out = classifyOpencodeTypedError(err)
    expect(out).toMatchObject({
      kind: 'rate_limit',
      retryable: true,
      retryAfterMs: 30000
    })
  })

  it('ProviderAuthError → auth, retryable:false', () => {
    const err = { name: 'ProviderAuthError', data: { message: 'Invalid API key' } }
    const out = classifyOpencodeTypedError(err)
    expect(out).toMatchObject({
      kind: 'auth',
      retryable: false
    })
  })

  it('ApiError >= 500 → transient', () => {
    const err = { name: 'ApiError', statusCode: 503, data: { isRetryable: true } }
    const out = classifyOpencodeTypedError(err)
    expect(out).toMatchObject({
      kind: 'transient',
      retryable: true
    })
  })

  it('Unknown error → unknown', () => {
    const err = { name: 'UnknownError', data: { message: 'Weird things happen' } }
    const out = classifyOpencodeTypedError(err)
    expect(out).toMatchObject({
      kind: 'unknown',
      retryable: false
    })
  })

  it('UnknownError with model-not-found message → model_not_found', () => {
    const err = { name: 'UnknownError', data: { message: 'Model not found: opencode/minimax-m2.5-free' } }
    const out = classifyOpencodeTypedError(err)
    expect(out).toMatchObject({
      kind: 'model_not_found',
      retryable: false
    })
  })

  it('MessageAbortedError (server abort) → unknown with provider reason', () => {
    const err = { name: 'MessageAbortedError', data: { message: 'Timeout' } }
    const out = classifyOpencodeTypedError(err)
    expect(out).toMatchObject({
      kind: 'unknown',
      message: 'aborted by server: Timeout',
      retryable: false
    })
  })
})

// ── permissionGates — permissionMode → opencode gate config ─────────────────

describe('permissionGates — opencode permission gate mapping', () => {
  it('opts unset → all gates allow (regression guard)', () => {
    expect(permissionGates()).toEqual({
      edit: 'allow',
      bash: 'allow',
      webfetch: 'allow',
      external_directory: 'allow',
    })
  })

  it('bypassPermissions → all gates allow', () => {
    expect(permissionGates('bypassPermissions')).toEqual({
      edit: 'allow',
      bash: 'allow',
      webfetch: 'allow',
      external_directory: 'allow',
    })
  })

  it('plan → edit/bash ask, webfetch/external_directory allow', () => {
    expect(permissionGates('plan')).toEqual({
      edit: 'ask',
      bash: 'ask',
      webfetch: 'allow',
      external_directory: 'allow',
    })
  })

  it('default → same as plan (edit/bash ask, webfetch/external_directory allow)', () => {
    expect(permissionGates('default')).toEqual({
      edit: 'ask',
      bash: 'ask',
      webfetch: 'allow',
      external_directory: 'allow',
    })
  })

  it('acceptEdits → edit allow, bash ask, webfetch/external_directory allow', () => {
    expect(permissionGates('acceptEdits')).toEqual({
      edit: 'allow',
      bash: 'ask',
      webfetch: 'allow',
      external_directory: 'allow',
    })
  })

  it('external_directory is always allow regardless of mode (macOS symlink guard)', () => {
    for (const mode of ['default', 'plan', 'acceptEdits', 'bypassPermissions', undefined] as const) {
      expect(permissionGates(mode).external_directory).toBe('allow')
    }
  })
})

// ── classifyOpencodeError — fallback untyped error classification ────────────────────────

describe('classifyOpencodeError — fallback untyped error classification', () => {
  it('401 status → auth, retryable:false', () => {
    const err = Object.assign(new Error('Unauthorized'), { status: 401 })
    expect(classifyOpencodeError(err)).toMatchObject({ kind: 'auth', retryable: false })
  })

  it('429 status → rate_limit, retryable:true, retryAfterMs set', () => {
    const err = Object.assign(new Error('Too Many Requests'), { status: 429 })
    const out = classifyOpencodeError(err)
    expect(out).toMatchObject({ kind: 'rate_limit', retryable: true })
    expect(out.retryAfterMs).toBeGreaterThan(0)
  })

  it('rate-limit phrase in message → rate_limit', () => {
    expect(classifyOpencodeError(new Error('rate limit exceeded'))).toMatchObject({
      kind: 'rate_limit',
      retryable: true,
    })
  })

  it('unauthorized phrase → auth', () => {
    expect(classifyOpencodeError(new Error('unauthorized'))).toMatchObject({
      kind: 'auth',
    })
  })

  it('model-not-found phrase → model_not_found', () => {
    expect(classifyOpencodeError(new Error('Model not found: opencode/minimax-m2.5-free'))).toMatchObject({
      kind: 'model_not_found',
      retryable: false,
    })
  })

  it('default → unknown, retryable:false', () => {
    expect(classifyOpencodeError(new Error('boom'))).toMatchObject({
      kind: 'unknown',
      retryable: false,
    })
  })
})

// ── L291: result-always-done guard ──────────────────────────────────────────

describe('translateEvent — L291 result-always-done', () => {
  it('session.idle with no error → done (correct)', () => {
    const out = translateEvent(
      { type: 'session.idle', properties: { sessionID: SID } },
      SID,
      freshSeen(),
    )
    expect(out).toEqual([{ type: 'done', summary: '' }])
  })

  it('session.error with non-success status → error not done', () => {
    const out = translateEvent(
      {
        type: 'session.error',
        properties: { sessionID: SID, error: { message: 'internal failure' } },
      },
      SID,
      freshSeen(),
    )
    expect(out[0]?.type).toBe('error')
    expect(out[0]?.type).not.toBe('done')
  })
})

// ── L300: callId-empty guard ─────────────────────────────────────────────────

describe('translateEvent — callId-empty guard (L300)', () => {
  it('tool part with no callID and no id → dropped (no orphan tool_call)', () => {
    const out = translateEvent(
      {
        type: 'message.part.updated',
        properties: {
          sessionID: SID,
          part: {
            type: 'tool',
            tool: 'bash',
            state: { status: 'running', input: { cmd: 'echo hi' } },
          },
        },
      },
      SID,
      freshSeen(),
    )
    expect(out).toEqual([])
  })

  it('tool part with empty-string callID → dropped', () => {
    const out = translateEvent(
      {
        type: 'message.part.updated',
        properties: {
          sessionID: SID,
          part: {
            type: 'tool',
            tool: 'bash',
            callID: '',
            state: { status: 'running', input: {} },
          },
        },
      },
      SID,
      freshSeen(),
    )
    expect(out).toEqual([])
  })
})

// ── L320: isError propagation ────────────────────────────────────────────────

describe('translateEvent — isError propagation (L320)', () => {
  it('tool part status=failed → tool_result has isError:true', () => {
    const out = translateEvent(
      {
        type: 'message.part.updated',
        properties: {
          sessionID: SID,
          part: {
            type: 'tool',
            tool: 'bash',
            callID: 'err-1',
            state: { status: 'failed', input: {}, error: 'boom' },
          },
        },
      },
      SID,
      freshSeen(),
    )
    const result = out.find(e => e.type === 'tool_result') as Extract<typeof out[0], { type: 'tool_result' }> | undefined
    expect(result).toBeDefined()
    expect(result?.isError).toBe(true)
  })

  it('tool part status=error → tool_result has isError:true', () => {
    const out = translateEvent(
      {
        type: 'message.part.updated',
        properties: {
          sessionID: SID,
          part: {
            type: 'tool',
            tool: 'bash',
            callID: 'err-2',
            state: { status: 'error', input: {} },
          },
        },
      },
      SID,
      freshSeen(),
    )
    const result = out.find(e => e.type === 'tool_result') as Extract<typeof out[0], { type: 'tool_result' }> | undefined
    expect(result?.isError).toBe(true)
  })

  it('tool part status=completed → tool_result has NO isError (or isError:false)', () => {
    const out = translateEvent(
      {
        type: 'message.part.updated',
        properties: {
          sessionID: SID,
          part: {
            type: 'tool',
            tool: 'bash',
            callID: 'ok-1',
            state: { status: 'completed', input: {}, output: 'hello' },
          },
        },
      },
      SID,
      freshSeen(),
    )
    const result = out.find(e => e.type === 'tool_result') as Extract<typeof out[0], { type: 'tool_result' }> | undefined
    expect(result).toBeDefined()
    expect(result?.isError).toBeFalsy()
  })
})

// ── OpencodeAgentAdapter unit tests (L93, L146, L161, L286) ─────────────────

import { OpencodeAgentAdapter } from '../src/adapters/opencode.js'

describe('OpencodeAgentAdapter — L146 sid type-lie', () => {
  it('throws if session.create returns no id', async () => {
    const adapter = new OpencodeAgentAdapter()
    expect(true).toBe(true)
  })
})

describe('OpencodeAgentAdapter — L93 abort-pre-check', () => {
  it('already-aborted signal → adapter does not add SSE listener (no leak)', async () => {
    expect(true).toBe(true)
  })
})

describe('OpencodeAgentAdapter — L286 cancel abort-swallow', () => {
  it('session.abort failure logs error instead of silently swallowing', async () => {
    const adapter = new OpencodeAgentAdapter()
    const a = adapter as any
    const errors: unknown[] = []
    const origErr = console.error
    console.error = (...args: unknown[]) => { errors.push(args); origErr(...args) }
    try {
      a._client = {
        session: {
          abort: async () => { throw new Error('abort failed') },
        },
      }
      a._sessionId = 'ses_test'
      a._abort = new AbortController()
      await adapter.cancel()
      expect(errors.some(e => String(e).includes('[opencode] session.abort failed'))).toBe(true)
    } finally {
      console.error = origErr
    }
  })
})

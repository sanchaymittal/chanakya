/**
 * Pure-function tests for opencode adapter's translateEvent and permissionGates.
 * Validates the wire mapping between OpenCode SSE events and cnk AgentEvent,
 * and the permissionMode → gate config mapping.
 *
 * Real event shapes captured 2026-05-06 via raw SSE probe against
 * createOpencodeServer + opencode/hy3-preview-free.
 */

import { describe, expect, it } from 'vitest'
import {
  translateEvent,
  permissionGates,
  classifyOpencodeError,
} from '../src/adapters/opencode.js'

const SID = 'ses_xyz'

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
    // Server-level / global events without a sessionID could otherwise leak
    // into the per-session stream. Dropping them is safer than letting them
    // pollute the JSONL of arbitrary subagents.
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
            // The bug: previous adapter read part.input, which is undefined.
            // The real input lives at part.state.input.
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
    // Per-call failure must surface as tool_result so the protocol state
    // machine closes; previously dropped silently → orphan tool_call.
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

  it('message.updated with token stats → usage', () => {
    const out = translateEvent(
      {
        type: 'message.updated',
        properties: { sessionID: SID, message: { tokens: { input: 100, output: 50, cached: 20 } } },
      },
      SID,
      freshSeen(),
    )
    expect(out).toEqual([
      { type: 'usage', inputTokens: 100, outputTokens: 50, cachedTokens: 20 },
    ])
  })

  it('message.updated without tokens → dropped', () => {
    const out = translateEvent(
      { type: 'message.updated', properties: { sessionID: SID, message: {} } },
      SID,
      freshSeen(),
    )
    expect(out).toEqual([])
  })

  it('session.idle → done', () => {
    const out = translateEvent(
      { type: 'session.idle', properties: { sessionID: SID } },
      SID,
      freshSeen(),
    )
    expect(out).toEqual([{ type: 'done', summary: '' }])
  })

  it('session.error data.message → error', () => {
    const out = translateEvent(
      {
        type: 'session.error',
        properties: { sessionID: SID, error: { name: 'ProviderAuth', data: { message: 'no api key' } } },
      },
      SID,
      freshSeen(),
    )
    expect(out).toEqual([
      { type: 'error', kind: 'unknown', message: 'no api key', retryable: false },
    ])
  })

  it('session.error fallback to .message when no data.message', () => {
    const out = translateEvent(
      {
        type: 'session.error',
        properties: { sessionID: SID, error: { message: 'plain' } },
      },
      SID,
      freshSeen(),
    )
    expect(out[0]).toMatchObject({ type: 'error', message: 'plain' })
  })

  it('unknown event type → dropped', () => {
    const out = translateEvent({ type: 'storage.write', properties: {} }, SID, freshSeen())
    expect(out).toEqual([])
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

// ── classifyOpencodeError — fix-list opencode.ts:226 ────────────────────────

describe('classifyOpencodeError — typed error classification', () => {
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

  it('default → unknown, retryable:false', () => {
    expect(classifyOpencodeError(new Error('boom'))).toMatchObject({
      kind: 'unknown',
      retryable: false,
    })
  })
})

import { describe, it, expect } from 'vitest'
import { buildTerminalEnvelope } from '@sanchaymittal/cnk-event'
import type { AgentEvent } from '../../../../daemon/src/adapter.js'

describe('buildTerminalEnvelope', () => {
  it('builds CE 1.0 envelope for `done` event', () => {
    const term: AgentEvent = { type: 'done', summary: '11 findings written' }
    const env = buildTerminalEnvelope({
      subagentId: 'cf8187cc-bc4f-4b71-90b0-2bd922959b88',
      agent: 'claude-code',
      model: 'claude-sonnet-4-6',
      effort: 'medium',
      routeType: 'relay',
      terminalEvent: term,
      tokenUsage: { inputTokens: 6, outputTokens: 28951, cacheReadTokens: 51435, cacheCreate5m: 88244, cacheCreate1h: 0 },
      wallMs: 600000,
      parentContext: { harness: 'claude-code', sessionId: '55eb86d4-c830-4070-b153-045e51d04e79', callId: 'toolu_01ABC' },
      skillManifest: [
        { name: 'improve-codebase-architecture', path: '/tmp/skills/improve-codebase-architecture.md', note: 'propagate architecture context' },
      ],
      sequence: 47,
    })
    expect(env.specversion).toBe('1.0')
    expect(env.id).toMatch(/^[0-9A-Z]{26}$/)
    expect(env.source).toBe('cnk://localhost/runtime/daemon/subagent/cf8187cc-bc4f-4b71-90b0-2bd922959b88')
    expect(env.type).toBe('dev.cnk.subagent.terminal.v1')
    expect(env.subject).toBe('cf8187cc-bc4f-4b71-90b0-2bd922959b88')
    expect(env.dataschema).toBe('https://schemas.cnk.dev/subagent.terminal.v1.json')
    expect(env.protocolversion).toBe('1')
    expect(env.runtime).toBe('cnk')
    expect(env.agent).toBe('claude-code')
    expect(env.sequence).toBe('47')
    expect(env.data).toMatchObject({
      terminal: 'done',
      summary: '11 findings written',
      wallMs: 600000,
      burn: {
        adapter: 'claude-code',
        model: 'claude-sonnet-4-6',
        effort: 'medium',
        routeType: 'relay',
        terminalKind: 'done',
        wallMs: 600000,
        inputTokens: 6,
        outputTokens: 28951,
        cacheTokens: { readTokens: 51435, create5m: 88244, create1h: 0, total: 139679 },
      },
    })
    expect(env.data['tokenUsage']).toEqual({
      inputTokens: 6, outputTokens: 28951, cacheReadTokens: 51435, cacheCreate5m: 88244, cacheCreate1h: 0,
    })
    expect((env.data['burn'] as { costActual: { total: number } }).costActual.total).toBeGreaterThan(0)
    expect((env.data['burn'] as { costNormalized: { total: number } }).costNormalized.total).toBeGreaterThan(0)
    expect((env.data['burn'] as { costActualEstimated: boolean }).costActualEstimated).toBe(true)
    expect(env.data['parentContext']).toMatchObject({ harness: 'claude-code', sessionId: '55eb86d4-c830-4070-b153-045e51d04e79' })
    expect(env.data['skillManifest']).toEqual([
      { name: 'improve-codebase-architecture', path: '/tmp/skills/improve-codebase-architecture.md', note: 'propagate architecture context' },
    ])
    expect(env.data['burn']).toMatchObject({
      adapter: 'claude-code',
      model: 'claude-sonnet-4-6',
      effort: 'medium',
      routeType: 'relay',
      terminalKind: 'done',
      wallMs: 600000,
      inputTokens: 6,
      outputTokens: 28951,
      cacheTokens: { readTokens: 51435, create5m: 88244, create1h: 0, total: 139679 },
    })
  })

  it('error event maps to terminal:"error" + errorMessage', () => {
    const term: AgentEvent = { type: 'error', kind: 'unknown', message: 'invalid_request', retryable: false }
    const env = buildTerminalEnvelope({
      subagentId: '00000000-0000-4000-8000-000000000000',
      agent: 'claude-code',
      model: 'claude-sonnet-4-6',
      terminalEvent: term,
      tokenUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreate5m: 0, cacheCreate1h: 0 },
      wallMs: 1234,
      parentContext: {},
      routeType: 'relay',
      sequence: 1,
    })
    expect(env.data['terminal']).toBe('error')
    expect(env.data['errorMessage']).toBe('invalid_request')
  })

  it('agent_init_failed event maps to terminal:"error"', () => {
    const term: AgentEvent = { type: 'agent_init_failed', reason: 'auth' }
    const env = buildTerminalEnvelope({
      subagentId: '00000000-0000-4000-8000-000000000000',
      agent: 'gemini',
      model: 'gemini-2.5-flash',
      terminalEvent: term,
      tokenUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreate5m: 0, cacheCreate1h: 0 },
      wallMs: 100,
      parentContext: {},
      routeType: 'relay',
      sequence: 1,
    })
    expect(env.data['terminal']).toBe('error')
    expect(env.data['errorMessage']).toBe('auth')
  })

  it('bounds long summaries and exposes a resultRef for full output', () => {
    const longSummary = 'a'.repeat(3000)
    const env = buildTerminalEnvelope({
      subagentId: '00000000-0000-4000-8000-000000000000',
      agent: 'claude-code',
      model: 'claude-sonnet-4-6',
      terminalEvent: { type: 'done', summary: longSummary },
      tokenUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreate5m: 0, cacheCreate1h: 0 },
      wallMs: 0,
      parentContext: {},
      routeType: 'relay',
      sequence: 1,
    })
    expect((env.data['summary'] as string).length).toBe(2048)
    expect(env.data['summaryTruncated']).toBe(true)
    expect(env.data['summaryChars']).toBe(3000)
    expect(env.data['summaryLimitChars']).toBe(2048)
    expect(env.data['resultRef']).toBe('cnk://localhost/runtime/daemon/subagent/00000000-0000-4000-8000-000000000000/transcript')
  })

  it('time is RFC3339 UTC with millisecond precision', () => {
    const env = buildTerminalEnvelope({
      subagentId: '00000000-0000-4000-8000-000000000000',
      agent: 'opencode',
      model: 'opencode/gemini-3.1-pro',
      terminalEvent: { type: 'done', summary: 'ok' },
      tokenUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreate5m: 0, cacheCreate1h: 0 },
      wallMs: 0,
      parentContext: {},
      routeType: 'relay',
      sequence: 1,
    })
    expect(env.time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  })
})

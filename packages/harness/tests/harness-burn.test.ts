import { describe, expect, it } from 'vitest'
import { buildBurnSummary } from '../src/harness/burn.js'
import { buildTerminalEnvelope } from '@sanchaymittal/cnk-event'
import type { AgentEvent } from '@sanchaymittal/cnk-adapters'

describe('burn summary', () => {
  it('builds a compact burn object from token usage', () => {
    const burn = buildBurnSummary({
      adapter: 'mock',
      model: 'claude-sonnet-4-6',
      effort: 'high',
      routeType: 'relay',
      terminalKind: 'done',
      tokenUsage: {
        inputTokens: 1,
        outputTokens: 2,
        cacheReadTokens: 3,
        cacheCreate5m: 4,
        cacheCreate1h: 5,
      },
      wallMs: 99,
    })
    expect(burn).toMatchObject({
      adapter: 'mock',
      model: 'claude-sonnet-4-6',
      effort: 'high',
      routeType: 'relay',
      terminalKind: 'done',
      wallMs: 99,
      inputTokens: 1,
      outputTokens: 2,
      cacheTokens: { readTokens: 3, create5m: 4, create1h: 5, total: 12 },
    })
    expect(burn.costEstimate.total).toBeGreaterThan(0)
  })

  it('is attached to terminal envelopes', () => {
    const term: AgentEvent = { type: 'done', summary: 'ok' }
    const env = buildTerminalEnvelope({
      subagentId: 'cf8187cc-bc4f-4b71-90b0-2bd922959b88',
      agent: 'mock',
      model: 'claude-sonnet-4-6',
      effort: 'medium',
      routeType: 'relay',
      terminalEvent: term,
      tokenUsage: {
        inputTokens: 1,
        outputTokens: 2,
        cacheReadTokens: 3,
        cacheCreate5m: 4,
        cacheCreate1h: 5,
      },
      wallMs: 42,
      parentContext: {},
      sequence: 1,
    })
    expect(env.data['burn']).toMatchObject({
      adapter: 'mock',
      model: 'claude-sonnet-4-6',
      effort: 'medium',
      routeType: 'relay',
      terminalKind: 'done',
      wallMs: 42,
      inputTokens: 1,
      outputTokens: 2,
      cacheTokens: { readTokens: 3, create5m: 4, create1h: 5, total: 12 },
    })
  })
})

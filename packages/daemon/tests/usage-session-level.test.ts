import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { computeUsage } from '../src/usage.js'

describe('computeUsage — adapter session-level fallback', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cnk-usage-session-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('uses cnk session-level usage events for non-Claude adapters', () => {
    const subagentId = '00000000-0000-4000-8000-000000000123'
    const subagentsDir = join(dir, 'subagents')
    mkdirSync(subagentsDir, { recursive: true })
    const subagentJsonlPath = join(subagentsDir, `${subagentId}.jsonl`)
    writeFileSync(subagentJsonlPath, [
      JSON.stringify({
        ts: '2026-05-19T00:00:00.000Z',
        event: { type: 'subagent_started', agent: 'gemini', model: 'gemini-2.5-flash', cwd: '/repo' },
      }),
      JSON.stringify({
        ts: '2026-05-19T00:00:02.500Z',
        event: {
          type: 'usage',
          sessionLevel: true,
          inputTokens: 1200,
          outputTokens: 100,
          cachedTokens: 30,
          cacheCreationInputTokens: 7,
          ephemeral5mInputTokens: 5,
          ephemeral1hInputTokens: 2,
          model: 'gemini-2.5-flash',
          sessionId: 'gemini-session-1',
          costUsd: 0,
          durationMs: 2300,
          numTurns: 1,
          serviceTier: 'free-oauth',
        },
      }),
      JSON.stringify({
        ts: '2026-05-19T00:00:03.000Z',
        event: { type: 'done', summary: 'ok' },
      }),
    ].join('\n') + '\n')

    const result = computeUsage(subagentId, { subagentJsonlPath })

    expect(result.sessionId).toBe('gemini-session-1')
    expect(result.model).toBe('gemini-2.5-flash')
    expect(result.turns).toBe(1)
    expect(result.tokens).toEqual({
      input: 1200,
      output: 100,
      cacheCreate5m: 5,
      cacheCreate1h: 2,
      cacheRead: 30,
    })
    expect(result.cost.total).toBe(0)
    expect(result.burn).toMatchObject({
      adapter: 'gemini',
      model: 'gemini-2.5-flash',
      wallMs: 3000,
      inputTokens: 1200,
      outputTokens: 100,
    })
    // gemini free-oauth: costActual is honestly 0 (not an estimate), but
    // costNormalized still reflects tokens × public reference price so the
    // run is comparable to paid adapters on a quality-per-$ basis.
    expect(result.burn.costActual.total).toBe(0)
    expect(result.burn.costActualEstimated).toBe(false)
    expect(result.burn.costNormalized.total).toBeGreaterThan(0)
  })

  it('paid adapter with no real-cost signal (codex-style serviceTier): costActual is imputed and flagged', () => {
    const subagentId = '00000000-0000-4000-8000-000000000125'
    const subagentsDir = join(dir, 'subagents')
    mkdirSync(subagentsDir, { recursive: true })
    const subagentJsonlPath = join(subagentsDir, `${subagentId}.jsonl`)
    writeFileSync(subagentJsonlPath, [
      JSON.stringify({
        ts: '2026-05-19T00:00:00.000Z',
        event: { type: 'subagent_started', agent: 'codex', model: 'gpt-5.5', cwd: '/repo' },
      }),
      JSON.stringify({
        ts: '2026-05-19T00:00:02.500Z',
        event: {
          type: 'usage',
          sessionLevel: true,
          inputTokens: 1200,
          outputTokens: 100,
          cachedTokens: 30,
          model: 'gpt-5.5',
          sessionId: 'codex-session-1',
          costUsd: 0,
          durationMs: 2300,
          numTurns: 1,
          serviceTier: 'codex',
        },
      }),
      JSON.stringify({
        ts: '2026-05-19T00:00:03.000Z',
        event: { type: 'done', summary: 'ok' },
      }),
    ].join('\n') + '\n')

    const result = computeUsage(subagentId, { subagentJsonlPath })

    expect(result.burn.costNormalized.total).toBeGreaterThan(0)
    expect(result.burn.costActual.total).toBe(result.burn.costNormalized.total)
    expect(result.burn.costActualEstimated).toBe(true)
  })

  it('aggregates CNK usage events when an adapter has no session-level sidecar', () => {
    const subagentId = '00000000-0000-4000-8000-000000000124'
    const subagentsDir = join(dir, 'subagents')
    mkdirSync(subagentsDir, { recursive: true })
    const subagentJsonlPath = join(subagentsDir, `${subagentId}.jsonl`)
    writeFileSync(subagentJsonlPath, [
      JSON.stringify({
        ts: '2026-05-19T00:00:00.000Z',
        event: { type: 'subagent_started', agent: 'mock', model: 'mock-model', cwd: '/repo' },
      }),
      JSON.stringify({
        ts: '2026-05-19T00:00:01.000Z',
        event: { type: 'usage', inputTokens: 100, outputTokens: 50, cachedTokens: 10 },
      }),
      JSON.stringify({
        ts: '2026-05-19T00:00:02.000Z',
        event: { type: 'usage', inputTokens: 25, outputTokens: 5, cachedTokens: 1 },
      }),
      JSON.stringify({
        ts: '2026-05-19T00:00:03.000Z',
        event: { type: 'done', summary: 'ok' },
      }),
    ].join('\n') + '\n')

    const result = computeUsage(subagentId, { subagentJsonlPath })

    expect(result.sessionId).toBe(subagentId)
    expect(result.model).toBe('mock-model')
    expect(result.turns).toBe(2)
    expect(result.tokens).toEqual({
      input: 125,
      output: 55,
      cacheCreate5m: 0,
      cacheCreate1h: 0,
      cacheRead: 11,
    })
    expect(result.cost.total).toBe(0)
  })
})

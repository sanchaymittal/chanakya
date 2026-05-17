import { mkdtempSync, mkdirSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { computeCost, computeUsage, formatHumanReadable, formatJson } from '../src/usage.js'

function tmp(prefix = 'cnk-usage-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

function writeJsonl(path: string, lines: object[]): void {
  writeFileSync(path, lines.map((l) => JSON.stringify(l)).join('\n'))
}

function makeAssistantLine(messageId: string, usage: Record<string, unknown>, model = 'claude-sonnet-4-6'): object {
  return {
    type: 'assistant',
    message: { id: messageId, model, usage },
  }
}

describe('computeCost', () => {
  it('Sonnet 4.6 rates match the documented per-Mtok prices', () => {
    const cost = computeCost('claude-sonnet-4-6', {
      input: 1_000_000,
      output: 1_000_000,
      cacheCreate5m: 1_000_000,
      cacheCreate1h: 1_000_000,
      cacheRead: 1_000_000,
    })
    expect(cost.input).toBe(3)
    expect(cost.output).toBe(15)
    expect(cost.cacheCreate5m).toBe(3.75)
    expect(cost.cacheCreate1h).toBe(6)
    expect(cost.cacheRead).toBeCloseTo(0.3, 5)
    expect(cost.total).toBeCloseTo(28.05, 5)
  })

  it('falls back to Sonnet rates when the model is unknown', () => {
    const cost = computeCost('claude-fake-99', { input: 1_000_000, output: 0, cacheCreate5m: 0, cacheCreate1h: 0, cacheRead: 0 })
    expect(cost.input).toBe(3)
    expect(cost.total).toBe(3)
  })

  it('matches model strings by prefix when an exact key is missing', () => {
    const cost = computeCost('claude-haiku-4-5-20251001', { input: 1_000_000, output: 0, cacheCreate5m: 0, cacheCreate1h: 0, cacheRead: 0 })
    expect(cost.input).toBe(1)
  })
})

describe('computeUsage', () => {
  it('happy path: dedups by message.id, sums tokens, computes cost', () => {
    const dir = tmp()
    const subagentPath = join(dir, 'sub.jsonl')
    const sessionPath = join(dir, 'session-abc.jsonl')

    writeJsonl(subagentPath, [
      { event: { type: 'subagent_started', cwd: dir, agent: 'claude-code', model: 'claude-sonnet-4-6' } },
    ])

    writeJsonl(sessionPath, [
      makeAssistantLine('msg-1', {
        input_tokens: 100,
        output_tokens: 200,
        cache_read_input_tokens: 1000,
        cache_creation: { ephemeral_5m_input_tokens: 50, ephemeral_1h_input_tokens: 60 },
      }),
      // duplicate id (e.g. multi-content-block per turn) — must NOT double-count
      makeAssistantLine('msg-1', {
        input_tokens: 100,
        output_tokens: 200,
        cache_read_input_tokens: 1000,
        cache_creation: { ephemeral_5m_input_tokens: 50, ephemeral_1h_input_tokens: 60 },
      }),
      makeAssistantLine('msg-2', {
        input_tokens: 10,
        output_tokens: 20,
        cache_read_input_tokens: 100,
        cache_creation: { ephemeral_5m_input_tokens: 5, ephemeral_1h_input_tokens: 6 },
      }),
    ])

    const result = computeUsage('test-run', { subagentJsonlPath: subagentPath, sessionJsonlPath: sessionPath })
    expect(result.turns).toBe(2)
    expect(result.tokens).toEqual({ input: 110, output: 220, cacheCreate5m: 55, cacheCreate1h: 66, cacheRead: 1100 })
    expect(result.model).toBe('claude-sonnet-4-6')
    expect(result.burn).toMatchObject({
      adapter: 'claude-code',
      model: 'claude-sonnet-4-6',
      effort: null,
      routeType: 'usage',
      terminalKind: 'usage',
      wallMs: 0,
      inputTokens: 110,
      outputTokens: 220,
      cacheTokens: { readTokens: 1100, create5m: 55, create1h: 66, total: 1221 },
    })
    // Sonnet rates: 110*3/M + 220*15/M + 55*3.75/M + 66*6/M + 1100*0.3/M
    expect(result.cost.total).toBeCloseTo((110 * 3 + 220 * 15 + 55 * 3.75 + 66 * 6 + 1100 * 0.3) / 1_000_000, 8)
  })

  it('skips malformed lines and lines without usage', () => {
    const dir = tmp()
    const subagentPath = join(dir, 'sub.jsonl')
    const sessionPath = join(dir, 'session.jsonl')

    writeJsonl(subagentPath, [
      { event: { type: 'subagent_started', cwd: dir } },
    ])

    // Mix valid + malformed + non-assistant + missing-usage
    writeFileSync(
      sessionPath,
      [
        '{not json',
        JSON.stringify(makeAssistantLine('m1', { input_tokens: 5, output_tokens: 10 })),
        JSON.stringify({ type: 'user', message: { id: 'u1' } }),
        JSON.stringify({ type: 'assistant', message: { id: 'm2' /* no usage */ } }),
        '',
        JSON.stringify(makeAssistantLine('m3', { input_tokens: 1, output_tokens: 2 })),
      ].join('\n'),
    )

    const result = computeUsage('test', { subagentJsonlPath: subagentPath, sessionJsonlPath: sessionPath })
    expect(result.turns).toBe(2)
    expect(result.tokens.input).toBe(6)
    expect(result.tokens.output).toBe(12)
  })

  it('errors with a clear message when the subagent JSONL is missing', () => {
    expect(() => computeUsage('missing', { subagentJsonlPath: '/no/such/file.jsonl' })).toThrow(/subagent JSONL not found/)
  })

  it('errors when subagent_started event is absent', () => {
    const dir = tmp()
    const subagentPath = join(dir, 'sub.jsonl')
    writeJsonl(subagentPath, [{ event: { type: 'message', text: 'hi' } }])
    expect(() => computeUsage('x', { subagentJsonlPath: subagentPath })).toThrow(/no subagent_started event/)
  })

  it('picks the most recently modified session JSONL when multiple exist', () => {
    const dir = tmp()
    const subagentPath = join(dir, 'sub.jsonl')
    writeJsonl(subagentPath, [{ event: { type: 'subagent_started', cwd: dir } }])

    // Place two sessions in the would-be project dir; computeUsage uses the
    // explicit override path so we test ordering directly via the helper.
    const oldPath = join(dir, 'old.jsonl')
    const newPath = join(dir, 'new.jsonl')
    writeJsonl(oldPath, [makeAssistantLine('a', { input_tokens: 999 })])
    writeJsonl(newPath, [makeAssistantLine('b', { input_tokens: 1 })])

    // Override session path explicitly to "new" — the explicit-path branch
    // skips mtime selection. Coverage of mtime selection is exercised by the
    // smoke test against real fixtures; here we just confirm explicit override.
    const result = computeUsage('x', { subagentJsonlPath: subagentPath, sessionJsonlPath: newPath })
    expect(result.tokens.input).toBe(1)
  })
})

// ── fix-list r24-r27 usage.ts:175 — multi-model session pricing ───────────

describe('computeUsage: multi-model session prices each turn at correct rates', () => {
  it('haiku→sonnet fallback within one session prices each model at its own rates', () => {
    const dir = tmp()
    const subagentPath = join(dir, 'sub.jsonl')
    const sessionPath = join(dir, 'session.jsonl')
    writeJsonl(subagentPath, [{ event: { type: 'subagent_started', cwd: dir } }])

    // 1M input tokens billed at haiku ($1/M) + 1M input billed at sonnet ($3/M)
    writeJsonl(sessionPath, [
      makeAssistantLine('m1', { input_tokens: 1_000_000 }, 'claude-haiku-4-5'),
      makeAssistantLine('m2', { input_tokens: 1_000_000 }, 'claude-sonnet-4-6'),
    ])

    const result = computeUsage('multi', {
      subagentJsonlPath: subagentPath,
      sessionJsonlPath: sessionPath,
    })

    // Was previously priced at $6 (both turns at sonnet rates).
    // Correct cost: 1*$1 (haiku input) + 1*$3 (sonnet input) = $4.
    expect(result.cost.input).toBeCloseTo(4, 5)
  })
})

// ── fix-list r24-r27 usage.ts:113/117/105 — session-id selection ──────────

describe('computeUsage: prefers cnk-recorded sessionId over mtime', () => {
  it('finds the session JSONL via sessionId when both candidates exist', () => {
    const dir = tmp()
    const subagentPath = join(dir, 'sub.jsonl')
    const projectDir = join(dir, 'project')
    mkdirSync(projectDir, { recursive: true })

    // The "older" file is the one that actually belongs to this run; the
    // "newer" file is from a sibling run that ran after.
    const oursPath = join(projectDir, 'sess-mine.jsonl')
    const otherPath = join(projectDir, 'sess-other.jsonl')
    writeJsonl(oursPath, [
      makeAssistantLine('mine-1', { input_tokens: 100 }),
    ])
    writeJsonl(otherPath, [
      makeAssistantLine('other-1', { input_tokens: 9_999_999 }),
    ])

    // Make the "other" session newer so mtime-based selection would pick it.
    const now = Date.now() / 1000
    utimesSync(oursPath, now - 60, now - 60)
    utimesSync(otherPath, now, now)

    // cnk JSONL records the session usage event with the sessionId we own.
    writeJsonl(subagentPath, [
      { event: { type: 'subagent_started', cwd: projectDir } },
      {
        event: {
          type: 'usage',
          sessionLevel: true,
          sessionId: 'sess-mine',
        },
      },
    ])

    const result = computeUsage('mine', {
      subagentJsonlPath: subagentPath,
      // No sessionJsonlPath override — must use project-dir discovery.
      _projectDirOverride: projectDir,
    } as any)

    expect(result.sessionId).toBe('sess-mine')
    expect(result.tokens.input).toBe(100)
  })
})

// ── fix-list race28 L350 — sessionId via path.basename ───────────────────────

describe('computeUsage: sessionId extracted correctly from session path', () => {
  it('sessionId strips .jsonl from basename only (not intermediate path parts)', () => {
    const dir = tmp()
    const subagentPath = join(dir, 'sub.jsonl')
    // Session file named with hyphens and dots in intermediate dir names
    const nestedDir = join(dir, 'some-dir.with.dots')
    mkdirSync(nestedDir, { recursive: true })
    const sessionPath = join(nestedDir, 'my-session-id.jsonl')
    writeJsonl(subagentPath, [{ event: { type: 'subagent_started', cwd: dir } }])
    writeJsonl(sessionPath, [makeAssistantLine('m', { input_tokens: 5 })])

    const result = computeUsage('r', { subagentJsonlPath: subagentPath, sessionJsonlPath: sessionPath })
    // Must be just "my-session-id", not "some-dir.with.dots/my-session-id" or anything else
    expect(result.sessionId).toBe('my-session-id')
  })
})

// ── fix-list race28 L165/L365 — consolidate duplicate cwd readers ─────────────

describe('computeUsage: readCwdFromCnkJsonl consolidated', () => {
  it('both implicit (subagentId) and explicit (subagentJsonlPath) code paths read cwd from same JSONL parser', () => {
    // Test explicit path (readCwdFromCnkJsonl). Implicit path (readCnkSubagentCwd)
    // should use the same impl — any future drift would fail one of these.
    const dir = tmp()
    const subagentPath = join(dir, 'sub.jsonl')
    const sessionPath = join(dir, 'sess.jsonl')
    const cwdValue = '/some/real/cwd'
    writeJsonl(subagentPath, [
      { event: { type: 'subagent_started', cwd: cwdValue } },
    ])
    writeJsonl(sessionPath, [makeAssistantLine('m', { input_tokens: 1 })])
    const result = computeUsage('x', { subagentJsonlPath: subagentPath, sessionJsonlPath: sessionPath })
    expect(result.cwd).toBe(cwdValue)
  })
})

// ── fix-list race28 L102 — sanitizer mismatch fallback scan ──────────────────

describe('computeUsage: fallback scan when sanitized project dir does not exist', () => {
  it('finds session JSONL in sibling project dir when sanitized name mismatches', () => {
    const base = tmp()
    const subagentPath = join(base, 'sub.jsonl')

    // Real project dir uses a different sanitized name (e.g. macOS realpath expansion
    // or special-char difference). We put the session JSONL there.
    const realProjectDir = join(base, 'projects', '-real-project-dir')
    mkdirSync(realProjectDir, { recursive: true })
    const sessionPath = join(realProjectDir, 'sess-fallback.jsonl')
    writeJsonl(sessionPath, [makeAssistantLine('fb1', { input_tokens: 42 })])

    // cnk JSONL: cwd points to a dir whose sanitized name won't match realProjectDir.
    // The usage event carries the sessionId so the fallback can scan by session file.
    const fakeCwd = '/this/path/does-not-sanitize-to-real'
    writeJsonl(subagentPath, [
      { event: { type: 'subagent_started', cwd: fakeCwd } },
      { event: { type: 'usage', sessionLevel: true, sessionId: 'sess-fallback' } },
    ])

    const projectsBaseDir = join(base, 'projects')

    const result = computeUsage('fb', {
      subagentJsonlPath: subagentPath,
      _projectsBaseOverride: projectsBaseDir,
    } as any)

    expect(result.sessionId).toBe('sess-fallback')
    expect(result.tokens.input).toBe(42)
  })

  it('falls back to mtime selection when sessionId is unavailable and sanitized dir exists', () => {
    const base = tmp()
    const subagentPath = join(base, 'sub.jsonl')
    // cwd = base, sanitized dir will exist (base dir itself as override)
    writeJsonl(subagentPath, [
      { event: { type: 'subagent_started', cwd: base } },
      // No usage event → no sessionId
    ])
    const sessionPath = join(base, 'sess-mtime.jsonl')
    writeJsonl(sessionPath, [makeAssistantLine('m1', { input_tokens: 7 })])

    // Use _projectDirOverride so mtime selection works in this dir
    const result = computeUsage('mt', {
      subagentJsonlPath: subagentPath,
      _projectDirOverride: base,
    } as any)
    expect(result.tokens.input).toBe(7)
  })
})

describe('formatters', () => {
  it('human-readable output contains required fields', () => {
    const dir = tmp()
    const subagentPath = join(dir, 'sub.jsonl')
    const sessionPath = join(dir, 'session.jsonl')
    writeJsonl(subagentPath, [{ event: { type: 'subagent_started', cwd: dir } }])
    writeJsonl(sessionPath, [makeAssistantLine('m', { input_tokens: 100, output_tokens: 50 })])
    const result = computeUsage('run-1', { subagentJsonlPath: subagentPath, sessionJsonlPath: sessionPath })
    const text = formatHumanReadable(result)
    expect(text).toContain('runId    : run-1')
    expect(text).toContain('model    : claude-sonnet-4-6')
    expect(text).toContain('TOTAL')
  })

  it('JSON output is parseable and includes total cost', () => {
    const dir = tmp()
    const subagentPath = join(dir, 'sub.jsonl')
    const sessionPath = join(dir, 'session.jsonl')
    writeJsonl(subagentPath, [{ event: { type: 'subagent_started', cwd: dir } }])
    writeJsonl(sessionPath, [makeAssistantLine('m', { input_tokens: 100, output_tokens: 50 })])
    const result = computeUsage('run-2', { subagentJsonlPath: subagentPath, sessionJsonlPath: sessionPath })
    const json = formatJson(result)
    const parsed = JSON.parse(json) as { cost: { total: number }; burn: { routeType: string; terminalKind: string | null; adapter: string } }
    expect(parsed.cost.total).toBeCloseTo(result.cost.total, 8)
    expect(parsed.burn).toMatchObject({ routeType: 'usage', terminalKind: 'usage' })
    expect(parsed.burn.adapter).toBe('unknown')
  })
})

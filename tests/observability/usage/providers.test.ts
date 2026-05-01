/**
 * Tests for provider parsers: claude, gemini, antigravity stubs.
 * Uses temp files in a tmpdir rather than mocking homedir.
 */
import { expect, test, beforeAll, afterAll } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'

let tmpDir: string

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-test-usage-'))
})

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

// ── Claude provider ─────────────────────────────────────────────────────────

test('claude provider: discoverSessions returns projects in discoveryRoot', async () => {
  const { claude } = await import('../../../src/observability/usage/providers/claude')

  const projectsDir = path.join(tmpDir, '.claude', 'projects', 'my-project')
  fs.mkdirSync(projectsDir, { recursive: true })

  const sessions = await claude.discoverSessions(tmpDir)
  expect(sessions.length).toBeGreaterThanOrEqual(1)
  expect(sessions.some(s => s.project === 'my-project')).toBe(true)
})

test('claude provider: parses JSONL tokens correctly', async () => {
  const { claude } = await import('../../../src/observability/usage/providers/claude')

  const projectsDir = path.join(tmpDir, '.claude', 'projects', 'test-proj-parse')
  fs.mkdirSync(projectsDir, { recursive: true })

  const sessionId = 'sess-abc123'
  const jsonl = [
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'hello' }, timestamp: '2026-05-01T10:00:00Z' }),
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-05-01T10:00:05Z',
      message: {
        id: 'msg_001',
        role: 'assistant',
        model: 'claude-sonnet-4-6-20250514',
        usage: { input_tokens: 1000, output_tokens: 200, cache_creation_input_tokens: 0, cache_read_input_tokens: 500 },
        content: [],
      },
    }),
  ].join('\n')

  fs.writeFileSync(path.join(projectsDir, `${sessionId}.jsonl`), jsonl)

  const sources = await claude.discoverSessions(tmpDir)
  const source = sources.find(s => s.project === 'test-proj-parse')
  expect(source).toBeDefined()

  const seenKeys = new Set<string>()
  const parser = claude.createSessionParser(source!, seenKeys)
  const calls: any[] = []
  for await (const call of parser.parse()) {
    calls.push(call)
  }

  expect(calls).toHaveLength(1)
  expect(calls[0].inputTokens).toBe(1000)
  expect(calls[0].outputTokens).toBe(200)
  expect(calls[0].cacheReadInputTokens).toBe(500)
  expect(calls[0].provider).toBe('claude')
  expect(calls[0].sessionId).toBe(sessionId)
})

test('claude provider: deduplicates by message id', async () => {
  const { claude } = await import('../../../src/observability/usage/providers/claude')

  const projectsDir = path.join(tmpDir, '.claude', 'projects', 'test-proj-dedup')
  fs.mkdirSync(projectsDir, { recursive: true })

  const line = JSON.stringify({
    type: 'assistant',
    timestamp: '2026-05-01T10:00:05Z',
    message: {
      id: 'msg_dedup_001',
      role: 'assistant',
      model: 'claude-sonnet-4-5',
      usage: { input_tokens: 100, output_tokens: 50 },
      content: [],
    },
  })

  fs.writeFileSync(path.join(projectsDir, 'sess-dedup.jsonl'), line)

  const sources = await claude.discoverSessions(tmpDir)
  const source = sources.find(s => s.project === 'test-proj-dedup')!

  const seenKeys = new Set<string>()
  const parser1 = claude.createSessionParser(source, seenKeys)
  const calls1: any[] = []
  for await (const c of parser1.parse()) calls1.push(c)
  expect(calls1).toHaveLength(1)

  // Parse again with same seenKeys — should produce nothing (deduped)
  const parser2 = claude.createSessionParser(source, seenKeys)
  const calls2: any[] = []
  for await (const c of parser2.parse()) calls2.push(c)
  expect(calls2).toHaveLength(0)
})

test('claude provider: discoverSessions returns empty when dir missing', async () => {
  const { claude } = await import('../../../src/observability/usage/providers/claude')
  const sessions = await claude.discoverSessions('/nonexistent/path/xyz')
  expect(sessions).toHaveLength(0)
})

// ── Gemini provider ──────────────────────────────────────────────────────────

test('gemini provider: parses session JSON correctly', async () => {
  const { gemini } = await import('../../../src/observability/usage/providers/gemini')

  const chatsDir = path.join(tmpDir, '.gemini', 'tmp', 'run-gemini-test', 'chats')
  fs.mkdirSync(chatsDir, { recursive: true })

  const session = {
    sessionId: 'gemini-session-123',
    startTime: '2026-05-01T10:00:00Z',
    lastUpdated: '2026-05-01T10:05:00Z',
    messages: [
      { id: 'u1', type: 'user', content: 'help me code', timestamp: '2026-05-01T10:00:01Z' },
      {
        id: 'g1',
        type: 'gemini',
        content: 'sure!',
        timestamp: '2026-05-01T10:00:05Z',
        model: 'gemini-2.5-flash',
        tokens: { input: 500, output: 100, cached: 50, thoughts: 20 },
        toolCalls: [],
      },
    ],
  }

  fs.writeFileSync(path.join(chatsDir, 'session-001.json'), JSON.stringify(session))

  const sources = await gemini.discoverSessions(tmpDir)
  expect(sources.length).toBeGreaterThanOrEqual(1)

  const source = sources.find(s => s.project === 'run-gemini-test')!
  expect(source).toBeDefined()

  const seenKeys = new Set<string>()
  const parser = gemini.createSessionParser(source, seenKeys)
  const calls: any[] = []
  for await (const c of parser.parse()) calls.push(c)

  expect(calls).toHaveLength(1)
  expect(calls[0].provider).toBe('gemini')
  // freshInput = totalInput - totalCached = 500 - 50 = 450
  expect(calls[0].inputTokens).toBe(450)
  expect(calls[0].cachedInputTokens).toBe(50)
})

// ── Antigravity provider ─────────────────────────────────────────────────────

test('antigravity provider: discoverSessions returns empty', async () => {
  const { antigravity } = await import('../../../src/observability/usage/providers/antigravity')
  const sessions = await antigravity.discoverSessions()
  expect(sessions).toHaveLength(0)
})

test('antigravity provider: parser yields nothing', async () => {
  const { antigravity } = await import('../../../src/observability/usage/providers/antigravity')
  const source = { path: '/fake', project: 'fake', provider: 'antigravity' }
  const seenKeys = new Set<string>()
  const parser = antigravity.createSessionParser(source, seenKeys)
  const calls: any[] = []
  for await (const c of parser.parse()) calls.push(c)
  expect(calls).toHaveLength(0)
})

// ── models.ts ────────────────────────────────────────────────────────────────

test('calculateCost: known model returns non-zero', async () => {
  // claude-sonnet-4-5 is in the pricing snapshot
  const { calculateCost } = await import('../../../src/observability/usage/models')
  const cost = calculateCost('claude-sonnet-4-5', 1_000_000, 1_000_000, 0, 0, 0)
  expect(cost).toBeGreaterThan(0)
})

test('calculateCost: unknown model returns 0', async () => {
  const { calculateCost } = await import('../../../src/observability/usage/models')
  const cost = calculateCost('totally-fake-model-xyz', 1_000_000, 1_000_000, 0, 0, 0)
  expect(cost).toBe(0)
})

// ── format.ts ────────────────────────────────────────────────────────────────

test('formatTokens: formats large numbers correctly', async () => {
  const { formatTokens } = await import('../../../src/observability/usage/format')
  expect(formatTokens(1_500_000)).toBe('1.5M')
  expect(formatTokens(2_500)).toBe('2.5K')
  expect(formatTokens(500)).toBe('500')
})

test('formatCost: formats cost correctly', async () => {
  const { formatCost } = await import('../../../src/observability/usage/format')
  expect(formatCost(0)).toBe('$0.00')
  expect(formatCost(1.5)).toBe('$1.50')
  expect(formatCost(0.001)).toBe('$0.0010')
})

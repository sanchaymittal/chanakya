/**
 * spawn-agent v2 streaming UX — formatter tests.
 *
 * All tests synthesize MemEvent objects directly — no live agent required.
 * Follows vitest patterns used across tests/cli/.
 */
import { describe, it, expect } from 'vitest'
import type { MemEvent } from '../../src/memory/mempalace'
import { SpawnAgentStreamFormatter } from '../../src/cli/formatters/spawn-agent-stream-formatter'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeEvent(type: string, payload: unknown, ts?: string): MemEvent {
  return {
    runId: 'test-run',
    type,
    payload,
    ts: ts ?? new Date().toISOString(),
  }
}

function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;]*m/g, '')
}

// ---------------------------------------------------------------------------
// 1. agent_started triggers parent header with glyph ⏺ and model
// ---------------------------------------------------------------------------
describe('SpawnAgentStreamFormatter — agent_started', () => {
  it('prints header with ⏺ glyph, agentName, truncated intent, and model', () => {
    const fmt = new SpawnAgentStreamFormatter({
      agentName: 'claude-code',
      intent: 'implement feature X',
      noGlyphs: false,
    })
    const out = fmt.ingest(makeEvent('agent_started', { agent: 'claude-code', model: 'claude-sonnet-4-6' }))
    const plain = stripAnsi(out)
    expect(plain).toContain('⏺')
    expect(plain).toContain('claude-code')
    expect(plain).toContain('implement feature X')
    expect(plain).toContain('claude-sonnet-4-6')
  })

  // 2. agent_started with unknown/missing model → placeholder; tool_call still works
  it('uses "..." placeholder when model missing; subsequent tool_call still renders', () => {
    const fmt = new SpawnAgentStreamFormatter({
      agentName: 'claude-code',
      intent: 'implement feature X',
      noGlyphs: false,
    })
    const headerOut = fmt.ingest(makeEvent('agent_started', { agent: 'claude-code' }))
    const headerPlain = stripAnsi(headerOut)
    expect(headerPlain).toContain('...')

    const toolOut = fmt.ingest(makeEvent('tool_call', { tool: 'ReadFile', callId: 'c1', input: { path: '/foo/bar.ts' } }))
    const toolPlain = stripAnsi(toolOut)
    expect(toolPlain).toContain('ReadFile')
    expect(toolPlain).toContain('Running')
  })
})

// ---------------------------------------------------------------------------
// 3. tool_call produces ⎿ ToolName(args) indented line with Running…
// ---------------------------------------------------------------------------
describe('SpawnAgentStreamFormatter — tool_call', () => {
  it('renders ⎿ glyph + tool name + args + Running…', () => {
    const fmt = new SpawnAgentStreamFormatter({
      agentName: 'claude-code',
      intent: 'do something',
      noGlyphs: false,
    })
    fmt.ingest(makeEvent('agent_started', { agent: 'claude-code', model: 'm1' }))
    const out = fmt.ingest(makeEvent('tool_call', { tool: 'Bash', callId: 'c1', input: { cmd: 'ls -la' } }))
    const plain = stripAnsi(out)
    expect(plain).toContain('⎿')
    expect(plain).toContain('Bash')
    expect(plain).toContain('Running')
  })

  it('prepends a kind-glyph when toolKind is provided', () => {
    const fmt = new SpawnAgentStreamFormatter({
      agentName: 'codex',
      intent: 'do something',
      noGlyphs: false,
    })
    fmt.ingest(makeEvent('agent_started', { agent: 'codex', model: 'gpt-5' }))
    const bash = stripAnsi(fmt.ingest(makeEvent('tool_call', { tool: 'bash', toolKind: 'bash', input: { command: 'ls' } })))
    const file = stripAnsi(fmt.ingest(makeEvent('tool_call', { tool: 'file_change', toolKind: 'file_change', input: {} })))
    const mcp = stripAnsi(fmt.ingest(makeEvent('tool_call', { tool: 'linear.create_issue', toolKind: 'mcp', input: {} })))
    const search = stripAnsi(fmt.ingest(makeEvent('tool_call', { tool: 'web_search', toolKind: 'web_search', input: { q: 'foo' } })))
    expect(bash).toContain('⚡')
    expect(file).toContain('✎')
    expect(mcp).toContain('⚙')
    expect(search).toContain('⊕')
  })

  it('omits the kind-glyph when noGlyphs=true', () => {
    const fmt = new SpawnAgentStreamFormatter({
      agentName: 'codex',
      intent: 'do something',
      noGlyphs: true,
    })
    fmt.ingest(makeEvent('agent_started', { agent: 'codex', model: 'gpt-5' }))
    const out = stripAnsi(fmt.ingest(makeEvent('tool_call', { tool: 'bash', toolKind: 'bash', input: { command: 'ls' } })))
    expect(out).not.toContain('⚡')
    expect(out).toContain('bash')
  })

  // BLOCKER fix from PR #337 review: tool_call arriving WITHOUT prior agent_started
  // must prepend the header. Pre-fix impl would render the tool line with no header.
  it('prepends parent header when tool_call fires before agent_started', () => {
    const fmt = new SpawnAgentStreamFormatter({
      agentName: 'claude-code',
      intent: 'implement feature X',
      model: 'claude-sonnet-4-6',
      noGlyphs: false,
    })
    // No agent_started ingested first — straight to tool_call
    const out = fmt.ingest(makeEvent('tool_call', { tool: 'Bash', callId: 'c1', input: { command: 'ls' } }))
    const plain = stripAnsi(out)
    // Header line must appear FIRST, then the tool line
    const headerIdx = plain.indexOf('⏺')
    const toolIdx = plain.indexOf('⎿')
    expect(headerIdx).toBeGreaterThanOrEqual(0)
    expect(toolIdx).toBeGreaterThan(headerIdx)
    // Header content present
    expect(plain).toContain('claude-code')
    expect(plain).toContain('implement feature X')
    expect(plain).toContain('claude-sonnet-4-6')
    // Tool content present
    expect(plain).toContain('Bash')
  })

  // Defensive: circular / non-serializable tool input must not crash the formatter
  it('handles non-serializable tool_call input without throwing', () => {
    const fmt = new SpawnAgentStreamFormatter({
      agentName: 'claude-code',
      intent: 'test',
      noGlyphs: false,
    })
    fmt.ingest(makeEvent('agent_started', { agent: 'claude-code', model: 'm1' }))
    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(() => {
      fmt.ingest(makeEvent('tool_call', { tool: 'Bug', callId: 'c1', input: circular }))
    }).not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// 4. collapse threshold — 6 tool_calls with threshold 3 → first 3 visible, last 3 hidden
// ---------------------------------------------------------------------------
describe('SpawnAgentStreamFormatter — collapse threshold', () => {
  it('hides tool_calls beyond threshold; finalize() reports +N hidden', () => {
    const fmt = new SpawnAgentStreamFormatter({
      agentName: 'claude-code',
      intent: 'do work',
      collapseThreshold: 3,
      noGlyphs: false,
    })
    fmt.ingest(makeEvent('agent_started', { agent: 'claude-code', model: 'm1' }))

    const results: string[] = []
    for (let i = 1; i <= 6; i++) {
      results.push(
        fmt.ingest(makeEvent('tool_call', { tool: `Tool${i}`, callId: `c${i}`, input: {} }))
      )
    }

    // First 3 should be non-empty (rendered)
    expect(stripAnsi(results[0])).toContain('Tool1')
    expect(stripAnsi(results[1])).toContain('Tool2')
    expect(stripAnsi(results[2])).toContain('Tool3')

    // Last 3 should be empty (collapsed)
    expect(results[3]).toBe('')
    expect(results[4]).toBe('')
    expect(results[5]).toBe('')

    const summary = stripAnsi(fmt.finalize())
    expect(summary).toContain('+3')
    expect(summary).toContain('tool use')
  })

  it('finalize() returns empty string when no hidden tool calls', () => {
    const fmt = new SpawnAgentStreamFormatter({
      agentName: 'claude-code',
      intent: 'do work',
      collapseThreshold: 5,
      noGlyphs: false,
    })
    fmt.ingest(makeEvent('agent_started', { agent: 'claude-code', model: 'm1' }))
    fmt.ingest(makeEvent('tool_call', { tool: 'Tool1', callId: 'c1', input: {} }))
    expect(fmt.finalize()).toBe('')
  })
})

// ---------------------------------------------------------------------------
// 5. task_complete → (success in Xs) — elapsed from agent_started ts
// ---------------------------------------------------------------------------
describe('SpawnAgentStreamFormatter — task_complete', () => {
  it('produces success line with elapsed seconds computed from agent_started.ts', () => {
    const startTs = new Date('2024-01-01T00:00:00.000Z').toISOString()
    const completeTs = new Date('2024-01-01T00:00:05.000Z').toISOString()

    const fmt = new SpawnAgentStreamFormatter({
      agentName: 'claude-code',
      intent: 'do work',
      noGlyphs: false,
    })
    fmt.ingest(makeEvent('agent_started', { agent: 'claude-code', model: 'm1' }, startTs))
    const out = fmt.ingest(makeEvent('task_complete', { taskId: 'spawn', summary: 'done' }, completeTs))
    const plain = stripAnsi(out)
    expect(plain).toContain('success')
    // Pin exact format: catches regressions where elapsed becomes '?', '5000', or '5.0' without unit
    expect(plain).toContain('5.0s')
  })
})

// ---------------------------------------------------------------------------
// 6. task_failed → (failed: <reason truncated to 80 chars>)
// ---------------------------------------------------------------------------
describe('SpawnAgentStreamFormatter — task_failed', () => {
  it('produces failed line with reason (truncated to 80 chars)', () => {
    const reason = 'a'.repeat(120)
    const fmt = new SpawnAgentStreamFormatter({
      agentName: 'claude-code',
      intent: 'do work',
      noGlyphs: false,
    })
    fmt.ingest(makeEvent('agent_started', { agent: 'claude-code', model: 'm1' }))
    const out = fmt.ingest(makeEvent('task_failed', { reason }))
    const plain = stripAnsi(out)
    expect(plain).toContain('failed')
    // truncated reason should end with … and not be longer than 80+glyph chars
    expect(plain).toContain('…')
    // check that the reason shown is not the full 120 chars
    // output format: "(failed: <reason>)" — extract the reason part
    const match = plain.match(/\(failed:\s*(.*)\)/)
    const reasonShown = match?.[1] ?? ''
    // 80 visible chars + 1 for '…' = 81 max
    expect(reasonShown.replace('…', '').length).toBeLessThanOrEqual(80)
  })
})

// ---------------------------------------------------------------------------
// 7. noGlyphs: true — uses ASCII > and -- instead of ⏺ ⎿
// ---------------------------------------------------------------------------
describe('SpawnAgentStreamFormatter — ASCII fallback', () => {
  it('uses > and -- instead of ⏺ ⎿ when noGlyphs=true', () => {
    const fmt = new SpawnAgentStreamFormatter({
      agentName: 'claude-code',
      intent: 'do work',
      noGlyphs: true,
    })
    const headerOut = fmt.ingest(makeEvent('agent_started', { agent: 'claude-code', model: 'm1' }))
    const toolOut = fmt.ingest(makeEvent('tool_call', { tool: 'Bash', callId: 'c1', input: {} }))

    const headerPlain = stripAnsi(headerOut)
    const toolPlain = stripAnsi(toolOut)

    expect(headerPlain).toContain('>')
    expect(headerPlain).not.toContain('⏺')

    expect(toolPlain).toContain('--')
    expect(toolPlain).not.toContain('⎿')
  })
})

// ---------------------------------------------------------------------------
// 8. Truncation — intent > 80 chars gets …; tool args JSON > 60 chars gets …
// ---------------------------------------------------------------------------
describe('SpawnAgentStreamFormatter — truncation', () => {
  it('truncates intent longer than 80 chars with …', () => {
    const longIntent = 'x'.repeat(100)
    const fmt = new SpawnAgentStreamFormatter({
      agentName: 'claude-code',
      intent: longIntent,
      noGlyphs: false,
    })
    const out = fmt.ingest(makeEvent('agent_started', { agent: 'claude-code', model: 'm1' }))
    const plain = stripAnsi(out)
    expect(plain).toContain('…')
    // The truncated intent portion should not exceed 80 visible chars
    // (find the intent in the header line)
    const intentStart = plain.indexOf('claude-code(') + 'claude-code('.length
    const intentEnd = plain.indexOf(')', intentStart)
    const shownIntent = plain.slice(intentStart, intentEnd)
    expect(shownIntent.length).toBeLessThanOrEqual(82) // 80 + …
  })

  it('truncates tool args JSON longer than 60 chars with …', () => {
    const fmt = new SpawnAgentStreamFormatter({
      agentName: 'claude-code',
      intent: 'do work',
      noGlyphs: false,
    })
    fmt.ingest(makeEvent('agent_started', { agent: 'claude-code', model: 'm1' }))
    const longArg = 'y'.repeat(80)
    const out = fmt.ingest(
      makeEvent('tool_call', { tool: 'WriteFile', callId: 'c1', input: { path: longArg } })
    )
    const plain = stripAnsi(out)
    expect(plain).toContain('…')
  })
})

// ---------------------------------------------------------------------------
// 9. tool_result ingestion returns empty string (no line rewrite in v1)
// ---------------------------------------------------------------------------
describe('SpawnAgentStreamFormatter — tool_result', () => {
  it('returns empty string for tool_result (v1 does not rewrite lines)', () => {
    const fmt = new SpawnAgentStreamFormatter({
      agentName: 'claude-code',
      intent: 'do work',
      noGlyphs: false,
    })
    fmt.ingest(makeEvent('agent_started', { agent: 'claude-code', model: 'm1' }))
    fmt.ingest(makeEvent('tool_call', { tool: 'Bash', callId: 'c1', input: {} }))
    const out = fmt.ingest(makeEvent('tool_result', { tool: 'Bash', callId: 'c1', output: 'ok' }))
    expect(out).toBe('')
  })
})

// ---------------------------------------------------------------------------
// 10. Watcher integration — formatter.ingest called for each event in sequence
// ---------------------------------------------------------------------------
describe('SpawnAgentStreamFormatter — watcher integration (synthetic)', () => {
  it('processes 3 events in sequence and returns non-empty output for relevant types', () => {
    const fmt = new SpawnAgentStreamFormatter({
      agentName: 'claude-code',
      intent: 'sequential test',
      noGlyphs: true,
    })

    const events: MemEvent[] = [
      makeEvent('agent_started', { agent: 'claude-code', model: 'm1' }),
      makeEvent('tool_call', { tool: 'Bash', callId: 'c1', input: { cmd: 'echo hi' } }),
      makeEvent('task_complete', { taskId: 'spawn', summary: 'done' }),
    ]

    const outputs = events.map(e => fmt.ingest(e))

    // agent_started: non-empty header
    expect(outputs[0]).not.toBe('')
    expect(stripAnsi(outputs[0])).toContain('>')

    // tool_call: non-empty tool line
    expect(outputs[1]).not.toBe('')
    expect(stripAnsi(outputs[1])).toContain('Bash')

    // task_complete: non-empty summary line
    expect(outputs[2]).not.toBe('')
    expect(stripAnsi(outputs[2])).toContain('success')
  })
})

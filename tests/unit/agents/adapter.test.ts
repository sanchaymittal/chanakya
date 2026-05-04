import { describe, it, expect } from 'vitest'
import type { AgentEvent, ModelId, QuotaState } from '../../../src/agents/adapter'
import { deriveToolKind } from '../../../src/agents/adapter'

describe('AgentEvent union', () => {
  it('discriminates on `type`', () => {
    const events: AgentEvent[] = [
      { type: 'thought', text: 'planning' },
      { type: 'tool_call', name: 'read_file', args: { path: 'a.ts' }, callId: '1' },
      { type: 'tool_result', callId: '1', result: 'ok' },
      { type: 'message', text: 'hello' },
      { type: 'usage', inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
      { type: 'done', summary: 'finished' },
      { type: 'error', kind: 'rate_limit', message: 'slow down', retryable: true, retryAfterMs: 1000 },
    ]
    expect(events).toHaveLength(7)
    for (const e of events) {
      switch (e.type) {
        case 'thought': expect(typeof e.text).toBe('string'); break
        case 'tool_call': expect(typeof e.name).toBe('string'); break
        case 'tool_result': expect(typeof e.callId).toBe('string'); break
        case 'message': expect(typeof e.text).toBe('string'); break
        case 'usage': expect(typeof e.inputTokens).toBe('number'); break
        case 'done': expect(typeof e.summary).toBe('string'); break
        case 'error': expect(typeof e.kind).toBe('string'); break
      }
    }
  })

  it('ModelId is string-tagged', () => {
    const m: ModelId = 'opencode:anthropic/claude-sonnet-4-5'
    expect(m).toContain(':')
  })

  it('QuotaState has remaining + healthy', () => {
    const q: QuotaState = { remaining: 'unknown', healthy: true }
    expect(q.healthy).toBe(true)
  })
})

describe('deriveToolKind', () => {
  it('classifies bash-shaped tool names', () => {
    expect(deriveToolKind('bash')).toBe('bash')
    expect(deriveToolKind('shell')).toBe('bash')
    expect(deriveToolKind('run_shell_command')).toBe('bash')
    expect(deriveToolKind('shell_exec')).toBe('bash')
  })

  it('classifies file-change tool names', () => {
    expect(deriveToolKind('file_change')).toBe('file_change')
    expect(deriveToolKind('replace')).toBe('file_change')
    expect(deriveToolKind('write_file')).toBe('file_change')
    expect(deriveToolKind('edit')).toBe('file_change')
    expect(deriveToolKind('str_replace_editor')).toBe('file_change')
  })

  it('classifies web-search tool names — only the canonical names', () => {
    expect(deriveToolKind('web_search')).toBe('web_search')
    expect(deriveToolKind('web_fetch')).toBe('web_search')
    // Local code search must NOT classify as web_search
    expect(deriveToolKind('grep_search')).toBe('unknown')
    expect(deriveToolKind('code_search')).toBe('unknown')
  })

  it('detects MCP tools in both codex (`server.tool`) and Claude Code (`mcp__server__tool`) formats', () => {
    expect(deriveToolKind('linear.create_issue')).toBe('mcp')
    expect(deriveToolKind('chanakya.task_complete')).toBe('mcp')
    expect(deriveToolKind('mcp__claude_ai_Linear__create_attachment')).toBe('mcp')
    expect(deriveToolKind('mcp__computer-use__screenshot')).toBe('mcp')
  })

  it('classifies reasoning tool names', () => {
    expect(deriveToolKind('reasoning')).toBe('reasoning')
    expect(deriveToolKind('think')).toBe('reasoning')
  })

  it('returns unknown for unrecognized names', () => {
    expect(deriveToolKind('foo')).toBe('unknown')
    expect(deriveToolKind('random_tool')).toBe('unknown')
  })

  it('does not mis-classify `write*` (without underscore) as file_change', () => {
    expect(deriveToolKind('writer')).toBe('unknown')
    expect(deriveToolKind('writes_audit_log')).toBe('unknown')
    expect(deriveToolKind('write_file')).toBe('file_change')
    expect(deriveToolKind('write_log')).toBe('file_change')
  })

  it('does not mis-classify dotted non-MCP names as mcp', () => {
    expect(deriveToolKind('1.2.3')).toBe('unknown')
    expect(deriveToolKind('a.b.c')).toBe('unknown')
    expect(deriveToolKind('.local')).toBe('unknown')
    expect(deriveToolKind('foo.')).toBe('unknown')
  })

  it('is case-insensitive on the canonical names', () => {
    expect(deriveToolKind('BASH')).toBe('bash')
    expect(deriveToolKind('Replace')).toBe('file_change')
  })
})

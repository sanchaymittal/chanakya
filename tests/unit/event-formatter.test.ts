import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import chalk from 'chalk'
import { formatEvent, formatPair, formatEventStream } from '../../src/cli/formatters/event-formatter'
import type { MemEvent } from '../../src/memory/mempalace'

function makeEvent(type: string, payload: unknown = {}): MemEvent {
  return {
    runId: 'test-run',
    threadId: 'thread-1',
    type,
    payload,
    ts: new Date().toISOString(),
  }
}

describe('formatEvent', () => {
  describe('task:decision', () => {
    it('renders DECIDE with attempt, agent, model, effort, worktree, branch', () => {
      const event = makeEvent('task:decision', {
        attempt: 1,
        agent: 'claude-code',
        model: 'claude-sonnet-4-6',
        effort: 'max',
        worktree_root: '/tmp/wt',
        worktree_branch: 'chanakya/r/t',
      })
      const out = formatEvent(event)
      expect(out).toContain('attempt#1')
      expect(out).toContain('agent=claude-code')
      expect(out).toContain('model=claude-sonnet-4-6')
      expect(out).toContain('effort=max')
      expect(out).toContain('worktree=/tmp/wt')
      expect(out).toContain('branch=chanakya/r/t')
    })

    it('renders DECIDE without worktree line when root and branch are empty', () => {
      const event = makeEvent('task:decision', {
        attempt: 2,
        agent: 'gemini',
        model: 'gemini-2.0-flash',
        effort: 'medium',
      })
      const out = formatEvent(event)
      expect(out).toContain('DECIDE')
      expect(out).toContain('attempt#2')
      // Should not contain a worktree line when root/branch absent
      expect(out).not.toContain('worktree=')
    })
  })

  describe('agent_started', () => {
    it('renders cyan start with agent name', () => {
      const event = makeEvent('agent_started', { agent: 'gemini', mcpUrl: 'http://localhost:3000' })
      const out = formatEvent(event)
      expect(out).toContain('START')
      expect(out).toContain('gemini')
    })
  })

  describe('tool_call', () => {
    it('renders blue call with tool name and path input', () => {
      const event = makeEvent('tool_call', { tool: 'read_file', input: { path: '/src/index.ts' } })
      const out = formatEvent(event)
      expect(out).toContain('CALL')
      expect(out).toContain('read_file')
      expect(out).toContain('/src/index.ts')
    })

    it('renders blue call with tool name and cmd input', () => {
      const event = makeEvent('tool_call', { tool: 'run_bash', input: { cmd: 'git status' } })
      const out = formatEvent(event)
      expect(out).toContain('CALL')
      expect(out).toContain('run_bash')
      expect(out).toContain('git status')
    })
  })

  describe('tool_result (success)', () => {
    it('renders green result with byte count and first 100 chars', () => {
      const output = 'Hello world'
      const event = makeEvent('tool_result', { tool: 'read_file', output })
      const out = formatEvent(event)
      expect(out).toContain('RESULT')
      expect(out).toContain('11 bytes')
      expect(out).toContain('Hello world')
    })

    it('shows [expand] hint when output > 100 chars', () => {
      const output = 'x'.repeat(200)
      const event = makeEvent('tool_result', { tool: 'read_file', output })
      const out = formatEvent(event)
      expect(out).toContain('[expand]')
    })
  })

  describe('tool_result (error)', () => {
    it('renders red error with message', () => {
      const event = makeEvent('tool_result', { tool: 'run_bash', error: 'command not found: foo' })
      const out = formatEvent(event)
      expect(out).toContain('ERROR')
      expect(out).toContain('command not found: foo')
    })
  })

  describe('task_complete', () => {
    it('renders green done with taskId', () => {
      const event = makeEvent('task_complete', { taskId: 'task-abc', summary: 'done' })
      const out = formatEvent(event)
      expect(out).toContain('DONE')
      expect(out).toContain('task-abc')
    })
  })

  describe('task_failed', () => {
    it('renders red fail with reason', () => {
      const event = makeEvent('task_failed', { reason: 'timeout exceeded' })
      const out = formatEvent(event)
      expect(out).toContain('FAIL')
      expect(out).toContain('timeout exceeded')
    })
  })

  describe('run_complete', () => {
    it('renders failure with non-zero exit code and signal', () => {
      const event = makeEvent('run_complete', { status: 'failure', exit_code: 7, signal: 'SIGTERM', ts: new Date().toISOString() })
      const out = formatEvent(event)
      expect(out).toContain('FAIL')
      expect(out).toContain('run_complete')
      expect(out).toContain('exit=7')
      expect(out).toContain('SIGTERM')
    })

    it('renders success with zero exit code', () => {
      const event = makeEvent('run_complete', { status: 'success', exit_code: 0, signal: null, ts: new Date().toISOString() })
      const out = formatEvent(event)
      expect(out).toContain('DONE')
      expect(out).toContain('run_complete')
      expect(out).toContain('exit=0')
    })

    it('renders failure with exit code and no signal', () => {
      const event = makeEvent('run_complete', { status: 'failure', exit_code: 1, signal: null, ts: new Date().toISOString() })
      const out = formatEvent(event)
      expect(out).toContain('FAIL')
      expect(out).toContain('exit=1')
      expect(out).not.toContain('null')
    })
  })

  describe('subtask_complete', () => {
    it('renders green done with subtask label and taskId', () => {
      const event = makeEvent('subtask_complete', { taskId: 'sub-1', name: 'build', summary: 'ok' })
      const out = formatEvent(event)
      expect(out).toContain('DONE')
      expect(out).toContain('sub-1')
    })
  })

  describe('subtask_failed', () => {
    it('renders red fail with subtask label and reason', () => {
      const event = makeEvent('subtask_failed', { taskId: 'sub-2', name: 'test', reason: 'assertion error' })
      const out = formatEvent(event)
      expect(out).toContain('FAIL')
      expect(out).toContain('assertion error')
    })
  })

  describe('state:* events', () => {
    it('renders gray state with value', () => {
      const event = makeEvent('state:executing', { state: 'executing' })
      const out = formatEvent(event)
      expect(out).toContain('state')
      expect(out).toContain('executing')
    })

    it('handles state:pending', () => {
      const event = makeEvent('state:pending', { state: 'pending' })
      const out = formatEvent(event)
      expect(out).toContain('pending')
    })
  })

  describe('truncation', () => {
    it('truncates lines to max 150 chars (plus indicator)', () => {
      const long = 'a'.repeat(300)
      const event = makeEvent('task_complete', { taskId: long })
      const out = formatEvent(event)
      // The formatted line (without ANSI codes) may be longer due to prefix,
      // but the content should be truncated with the indicator present
      expect(out).toContain('more]')
    })

    it('does not truncate short lines', () => {
      const event = makeEvent('task_complete', { taskId: 'short-id' })
      const out = formatEvent(event)
      expect(out).not.toContain('more]')
    })
  })

  describe('json mode', () => {
    it('outputs raw JSON.stringify(event) — byte-identical regression guard', () => {
      const event = makeEvent('task_complete', { taskId: 'task-1', summary: 'all done' })
      const out = formatEvent(event, { json: true })
      expect(out).toBe(JSON.stringify(event))
    })

    it('json mode for tool_call also outputs raw event', () => {
      const event = makeEvent('tool_call', { tool: 'read_file', input: { path: '/foo' } })
      const out = formatEvent(event, { json: true })
      expect(out).toBe(JSON.stringify(event))
    })

    it('json mode preserves all event fields', () => {
      const event = makeEvent('agent_started', { agent: 'gemini' })
      const parsed = JSON.parse(formatEvent(event, { json: true }))
      expect(parsed.runId).toBe('test-run')
      expect(parsed.type).toBe('agent_started')
      expect(parsed.payload).toEqual({ agent: 'gemini' })
    })
  })

  describe('expand-results', () => {
    it('--expand-results shows full payload without [expand] hint', () => {
      const output = 'x'.repeat(200)
      const event = makeEvent('tool_result', { tool: 'read_file', output })
      const out = formatEvent(event, { expand: true })
      // Should NOT show [expand] hint when expand is enabled
      expect(out).not.toContain('[expand]')
    })

    it('--expand=<tool> expands only matching tool', () => {
      const output = 'x'.repeat(200)
      const event = makeEvent('tool_result', { tool: 'read_file', output })
      const outExpanded = formatEvent(event, { expand: ['read_file'] })
      const outNotExpanded = formatEvent(event, { expand: ['write_file'] })
      expect(outExpanded).not.toContain('[expand]')
      expect(outNotExpanded).toContain('[expand]')
    })
  })

  describe('NO_COLOR / chalk.level', () => {
    let savedLevel: number

    beforeEach(() => {
      savedLevel = chalk.level
    })

    afterEach(() => {
      chalk.level = savedLevel
    })

    it('produces plain text when chalk.level is 0', () => {
      chalk.level = 0
      const event = makeEvent('task_complete', { taskId: 'task-1' })
      const out = formatEvent(event)
      // No ANSI escape codes in plain mode
      expect(out).not.toMatch(/\x1b\[/)
      expect(out).toContain('DONE')
      expect(out).toContain('task-1')
    })
  })
})

describe('formatPair (tool_call + tool_result grouping)', () => {
  it('groups consecutive tool_call and tool_result as a paired block', () => {
    const callEvent = makeEvent('tool_call', { tool: 'read_file', input: { path: '/src/x.ts' } })
    const resultEvent = makeEvent('tool_result', { tool: 'read_file', output: 'content here' })
    const out = formatPair(callEvent, resultEvent)
    expect(out).toContain('├─')
    expect(out).toContain('└─')
    expect(out).toContain('CALL')
    expect(out).toContain('RESULT')
    expect(out).toContain('read_file')
  })

  it('groups error result in the pair', () => {
    const callEvent = makeEvent('tool_call', { tool: 'run_bash', input: { cmd: 'ls /nonexistent' } })
    const resultEvent = makeEvent('tool_result', { tool: 'run_bash', error: 'no such file' })
    const out = formatPair(callEvent, resultEvent)
    expect(out).toContain('├─')
    expect(out).toContain('└─')
    expect(out).toContain('ERROR')
    expect(out).toContain('no such file')
  })
})

describe('formatEventStream (pair grouping in stream)', () => {
  it('groups tool_call+tool_result pairs in a stream', () => {
    const events: MemEvent[] = [
      makeEvent('agent_started', { agent: 'gemini' }),
      makeEvent('tool_call', { tool: 'read_file', input: { path: '/src/x.ts' } }),
      makeEvent('tool_result', { tool: 'read_file', output: '285 bytes of content here' }),
      makeEvent('task_complete', { taskId: 'task-1', summary: 'done' }),
    ]

    const lines = formatEventStream(events)
    // Should produce 3 items: agent_started, pair block, task_complete
    expect(lines).toHaveLength(3)
    expect(lines[0]).toContain('START')
    expect(lines[1]).toContain('├─')
    expect(lines[2]).toContain('DONE')
  })

  it('does not pair tool_call followed by non-result', () => {
    const events: MemEvent[] = [
      makeEvent('tool_call', { tool: 'read_file', input: { path: '/foo' } }),
      makeEvent('agent_started', { agent: 'gemini' }),
    ]
    const lines = formatEventStream(events)
    expect(lines).toHaveLength(2)
    // First line should be tool_call without pair indicators
    expect(lines[0]).not.toContain('├─')
    expect(lines[1]).toContain('START')
  })

  it('matches tool_call+tool_result by tool name under interleaved execution', () => {
    // Interleaved scenario: two reads, then two results
    const events: MemEvent[] = [
      makeEvent('tool_call', { tool: 'read_file', input: { path: '/src/a.ts' } }),
      makeEvent('tool_call', { tool: 'read_file', input: { path: '/src/b.ts' } }),
      makeEvent('tool_result', { tool: 'read_file', output: 'content A' }),
      makeEvent('tool_result', { tool: 'read_file', output: 'content B' }),
    ]

    const lines = formatEventStream(events)
    // Should pair calls with results by tool name, not adjacency
    // Expected: 2 pairs (not 1 call + result + 1 call + result singleton)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('├─')
    expect(lines[1]).toContain('├─')
  })

  it('matches tool_call+tool_result by tool name under parallel execution', () => {
    // Parallel scenario: read and write interleaved, then results
    const events: MemEvent[] = [
      makeEvent('tool_call', { tool: 'read_file', input: { path: '/src/x.ts' } }),
      makeEvent('tool_call', { tool: 'write_file', input: { path: '/src/y.ts', content: 'new' } }),
      makeEvent('tool_result', { tool: 'read_file', output: 'content X' }),
      makeEvent('tool_result', { tool: 'write_file', output: 'written' }),
    ]

    const lines = formatEventStream(events)
    // Should produce 2 pairs: (read_file call+result), (write_file call+result)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('read_file')
    expect(lines[0]).toContain('├─')
    expect(lines[1]).toContain('write_file')
    expect(lines[1]).toContain('├─')
  })
})

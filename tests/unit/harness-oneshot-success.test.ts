/**
 * Tests for the one-shot adapter success/partial branch in harness.ts.
 * One-shot agents (e.g. antigravity) never call task_complete via MCP.
 * Harness must require non-empty stdout OR a tool_call event before marking success.
 * Also covers the timeout-with-no-tool-activity path (Task B).
 */
import { describe, it, expect } from 'vitest'
import { Harness } from '../../src/runtime/harness'
import { parseClaudeTokens } from '../../src/runtime/token-parser'
import type { CodingAgent } from '../../src/agents/index'
import type { ToolSet } from '../../src/runtime/tool-set'
import type { Session } from '../../src/runtime/session'
import type { Sandbox } from '../../src/runtime/sandbox'
import type { ContextPacket } from '../../src/types/task'
import type { SessionEvent } from '../../src/runtime/session'
import { EventEmitter } from 'events'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { DEFAULT_ANTIGRAVITY_MODEL } from '../../src/agents/defaults'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * One-shot agent whose process never exits (simulates a hang).
 * Used to exercise the timeout code path.
 */
function makeHangingOneShotAgent(): CodingAgent {
  return {
    name: 'hanging-oneshot',
    model: 'fake-model',
    available: async () => true,
    isOneShot: () => true,
    bootstrap: async () => {},
    start: async () => {
      const proc = new EventEmitter() as any
      proc.stderr = new EventEmitter()
      proc.stdout = new EventEmitter()
      proc.kill = () => {} // swallow SIGTERM; process never exits on its own
      return proc
    },
  }
}

function makeOneShotAgent(stdout: string, exitCode = 0): CodingAgent {
  return {
    name: 'antigravity',
    model: DEFAULT_ANTIGRAVITY_MODEL,
    available: async () => true,
    isOneShot: () => true,
    bootstrap: async () => {},
    start: async () => {
      const proc = new EventEmitter() as any
      proc.stderr = new EventEmitter()
      proc.stdout = new EventEmitter()
      proc.kill = () => {}

      setImmediate(() => {
        if (stdout.length > 0) {
          proc.stdout.emit('data', Buffer.from(stdout))
        }
        proc.emit('exit', exitCode)
      })

      return proc
    },
  }
}

function makeSessionWithEvents(events: SessionEvent[] = []): Session {
  let complete = false
  let summary = ''
  return {
    sessionId: 'test-oneshot:task-1',
    runId: 'test-oneshot',
    taskId: 'task-1',
    append: () => {},
    markComplete: (s: string) => { complete = true; summary = s },
    markFailed: () => { complete = true },
    isComplete: () => complete,
    isFailed: () => false,
    get completionSummary() { return summary },
    get failureReason() { return '' },
    events: () => events,
  } as unknown as Session
}

function makeToolSet(): ToolSet {
  return {
    definitions: () => [],
    execute: async () => '{}',
  } as unknown as ToolSet
}

function makeSandbox(): Sandbox {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-oneshot-'))
  return {
    root: dir,
    diffSinceBase: async () => '',
    commitAll: async () => {},
    push: async () => {},
    createPR: async () => ({ url: '' }),
    remove: async () => {},
  } as unknown as Sandbox
}

const CONTEXT: ContextPacket = {
  runGoal: 'test oneshot',
  taskName: 'test-task',
  taskId: 'task-1',
  taskIntent: 'do some work',
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Harness one-shot success guard', () => {
  it('returns failure when one-shot agent exits cleanly with empty stdout and no tool activity', async () => {
    const harness = new Harness()
    const session = makeSessionWithEvents([]) // no tool_call events
    const agent = makeOneShotAgent('') // empty stdout

    const result = await harness.run(agent, makeToolSet(), session, makeSandbox(), CONTEXT, 5000)

    expect(result.status).toBe('failure')
    expect(result.summary).toBe('one-shot agent exited without output or tool activity — no evidence of work')
  })

  it('returns success when one-shot agent exits with non-empty stdout', async () => {
    const harness = new Harness()
    const session = makeSessionWithEvents([]) // no tool_call events needed
    const agent = makeOneShotAgent('Task complete. Wrote hello.txt with content "hello".')

    const result = await harness.run(agent, makeToolSet(), session, makeSandbox(), CONTEXT, 5000)

    expect(result.status).toBe('success')
    expect(result.summary).toContain('hello.txt')
  })

  it('returns success when one-shot agent has no stdout but did invoke tools', async () => {
    const toolCallEvent: SessionEvent = {
      runId: 'test-oneshot',
      taskId: 'task-1',
      type: 'tool_call',
      payload: { tool: 'read_file', input: { path: '/tmp/foo' } },
      ts: new Date().toISOString(),
    }
    const harness = new Harness()
    const session = makeSessionWithEvents([toolCallEvent])
    const agent = makeOneShotAgent('') // empty stdout but has tool activity

    const result = await harness.run(agent, makeToolSet(), session, makeSandbox(), CONTEXT, 5000)

    expect(result.status).toBe('success')
  })

  it('failure result has explicit summary text for caller diagnostics', async () => {
    const harness = new Harness()
    const session = makeSessionWithEvents([])
    const agent = makeOneShotAgent('') // whitespace-only is also empty

    const result = await harness.run(agent, makeToolSet(), session, makeSandbox(), CONTEXT, 5000)

    expect(result.status).toBe('failure')
    expect(result.summary).toMatch(/no evidence of work/)
  })
})

// ---------------------------------------------------------------------------
// Timeout path: one-shot agent with no tool activity
// ---------------------------------------------------------------------------

describe('Harness one-shot timeout guard', () => {
  it('returns failure with "no tool activity" summary when one-shot agent hangs past timeout with no tool_call events', async () => {
    const harness = new Harness()
    // No tool_call events in session — agent started but did nothing observable.
    const session = makeSessionWithEvents([])
    const agent = makeHangingOneShotAgent()

    // Short timeout so the test runs quickly.
    const result = await harness.run(agent, makeToolSet(), session, makeSandbox(), CONTEXT, 300)

    expect(result.status).toBe('failure')
    expect(result.summary).toMatch(/no tool activity/)
    expect(result.summary).toMatch(/no work was done/)
  })

  it('falls through to generic timeout summary when one-shot agent hangs but had partial tool activity', async () => {
    const toolCallEvent: SessionEvent = {
      runId: 'test-oneshot',
      taskId: 'task-1',
      type: 'tool_call',
      payload: { tool: 'read_file', input: { path: '/tmp/foo' } },
      ts: new Date().toISOString(),
    }
    const harness = new Harness()
    // Session has a tool_call event — partial work was observed.
    const session = makeSessionWithEvents([toolCallEvent])
    const agent = makeHangingOneShotAgent()

    const result = await harness.run(agent, makeToolSet(), session, makeSandbox(), CONTEXT, 300)

    // Partial activity → fall through to generic timeout failure, not the "no tool activity" variant.
    expect(result.status).toBe('failure')
    expect(result.summary).toMatch(/timed out after/)
  })
})

// ---------------------------------------------------------------------------
// Rolling-buffer regression: one-shot agents use 16 MB cap, not 1 MB
// ---------------------------------------------------------------------------

describe('Harness one-shot rolling-buffer cap (p39-b1 regression)', () => {
  it('preserves leading content when one-shot agent emits >2 MB of stdout', async () => {
    // Construct stdout that exceeds the old 1 MB cap.
    // With the old 1 MB RollingBuffer a single 3 MB chunk was pushed then
    // immediately evicted (chunk > cap), leaving an empty buffer → failure.
    // With the new 16 MB cap the full content is retained.
    const leadingMarker = 'LEADING_CONTENT_PRESERVED\n'
    const filler = 'x'.repeat(2 * 1024 * 1024) + '\n' // 2 MB
    const trailingMarker = 'TASK_COMPLETE: all files written successfully'
    const bigStdout = leadingMarker + filler + trailingMarker

    const harness = new Harness()
    const session = makeSessionWithEvents([])
    const agent = makeOneShotAgent(bigStdout)

    const result = await harness.run(agent, makeToolSet(), session, makeSandbox(), CONTEXT, 5000)

    expect(result.status).toBe('success')
    expect(result.summary).toContain('LEADING_CONTENT_PRESERVED')
    expect(result.summary).toContain('TASK_COMPLETE')
  })

  it('still returns success for stdout just under 16 MB', async () => {
    // Verify the 16 MB boundary itself does not drop content.
    const stdout = 'START\n' + 'y'.repeat(15 * 1024 * 1024) + '\nEND'

    const harness = new Harness()
    const session = makeSessionWithEvents([])
    const agent = makeOneShotAgent(stdout)

    const result = await harness.run(agent, makeToolSet(), session, makeSandbox(), CONTEXT, 5000)

    expect(result.status).toBe('success')
    expect(result.summary).toContain('START')
    expect(result.summary).toContain('END')
  })
})

// ---------------------------------------------------------------------------
// parseClaudeTokens walk-from-end regression (p39-b1)
// ---------------------------------------------------------------------------

describe('parseClaudeTokens walk-from-end (p39-b1 regression)', () => {
  it('finds result event when preceding lines are truncated at buffer boundary', () => {
    // Simulate a buffer where the very first line is a truncated JSON fragment
    // (the start was dropped by the rolling buffer) followed by a valid result event.
    const stdout = [
      'runcated-fragment-from-buffer-boundary', // chopped JSON from before the buffer start
      '{"type":"assistant","message":{"content":[{"type":"text","text":"done"}]}}',
      '{"type":"result","usage":{"input_tokens":777,"output_tokens":333,"cache_read_input_tokens":99}}',
    ].join('\n')

    const result = parseClaudeTokens(stdout)

    expect(result.input_tokens).toBe(777)
    expect(result.output_tokens).toBe(333)
    expect(result.cached_tokens).toBe(99)
  })

  it('returns the LAST result event when multiple appear (walk-from-end finds it first)', () => {
    const stdout = [
      '{"type":"result","usage":{"input_tokens":1,"output_tokens":1,"cache_read_input_tokens":0}}',
      '{"type":"result","usage":{"input_tokens":500,"output_tokens":200,"cache_read_input_tokens":80}}',
    ].join('\n')

    const result = parseClaudeTokens(stdout)

    expect(result.input_tokens).toBe(500)
    expect(result.output_tokens).toBe(200)
    expect(result.cached_tokens).toBe(80)
  })

  it('returns zeros when stdout contains only a truncated (malformed) result line', () => {
    // The entire result line was chopped — no valid JSON survives.
    const stdout = '{"type":"result","usage":{"input_tokens":500,"out' // truncated mid-line

    const result = parseClaudeTokens(stdout)

    expect(result).toEqual({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 })
  })
})

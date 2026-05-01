import { describe, it, expect, vi, beforeEach } from 'vitest'
import EventEmitter from 'events'
import type { Session, SessionEvent } from '../../../src/runtime/session'
import type { CodingAgent } from '../../../src/agents'
import type { Sandbox } from '../../../src/runtime/sandbox'
import type { ContextPacket } from '../../../src/types/task'
import { Harness } from '../../../src/runtime/harness'

vi.mock('../../../src/runtime/mcp-server', () => ({
  ChanakayMCPServer: class {
    async start() {
      return { url: 'http://127.0.0.1:0' }
    }
    async stop() {}
  },
}))

vi.mock('../../../src/runtime/token-parser', () => ({
  parseGeminiTokens: vi.fn().mockResolvedValue({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 }),
  parseClaudeTokens: vi.fn().mockReturnValue({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 }),
  parseOpencodeTokens: vi.fn().mockReturnValue({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 }),
  extractGeminiTokensFromResult: vi.fn((payload: any) => {
    if (!payload.stats) return null
    return {
      input_tokens: Number(payload.stats.inputTokens ?? 0),
      output_tokens: Number(payload.stats.outputTokens ?? 0),
      cached_tokens: Number(payload.stats.cachedTokens ?? 0),
    }
  }),
}))

const insertTokenUsageMock = vi.fn()
vi.mock('../../../src/memory/sqlite', () => ({
  insertTokenUsage: (...args: any[]) => insertTokenUsageMock(...args),
}))

function makeFakeSession() {
  const appended: Array<{ type: string; payload: unknown }> = []
  let complete = false

  const session = {
    sessionId: 'r1:t1',
    runId: 'r1',
    taskId: 't1',
    threadId: 't1',
    completionSummary: '',
    failureReason: '',
    append: (type: string, payload: unknown) => {
      appended.push({ type, payload })
      if (type === 'task_complete') complete = true
    },
    events: (): SessionEvent[] =>
      appended.map(e => ({
        type: e.type,
        payload: e.payload,
        runId: 'r1',
        threadId: 't1',
        taskId: 't1',
        ts: '',
        schema_version: 1,
      })),
    isComplete: () => complete,
    isFailed: () => false,
    markComplete: (summary: string) => {
      complete = true
      session.completionSummary = summary
    },
  } as unknown as Session

  return { session, appended }
}

function makeFakeSandbox(): Sandbox {
  return {
    root: '/tmp/sandbox',
    branch: 'feat/x',
    diffSinceBase: async () => '',
    hasCommitsBeyondBase: () => false,
  } as unknown as Sandbox
}

describe('Harness stream-json wiring for gemini', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('emits session events from JSONL stdout for gemini agent', async () => {
    const { session, appended } = makeFakeSession()

    const stdoutEmitter = new EventEmitter()
    const stderrEmitter = new EventEmitter()
    const procEmitter = new EventEmitter()
    const fakeProc: any = {
      stdout: stdoutEmitter,
      stderr: stderrEmitter,
      on: (e: string, fn: (...a: any[]) => void) => procEmitter.on(e, fn),
      kill: () => {},
    }

    const fakeAgent: CodingAgent = {
      name: 'gemini',
      model: 'gemini-2.5-flash',
      available: async () => true,
      bootstrap: async () => {},
      start: async () => fakeProc,
      isOneShot: () => false,
      probeQuota: async () => false,
    }

    const contextPacket: ContextPacket = {
      runGoal: 'g',
      taskName: 'n',
      taskId: 't1',
      taskIntent: 'do',
    }

    const runPromise = new Harness({ repoUrlPrefixFn: () => null }).run(
      fakeAgent,
      {} as any,
      session,
      makeFakeSandbox(),
      contextPacket,
      5_000,
      5_000,
    )

    // Wait for harness to call agent.start() and register stdout listener
    await new Promise(r => setTimeout(r, 20))

    // Emit JSONL lines as stdout data
    const emit = (line: string) =>
      stdoutEmitter.emit('data', Buffer.from(line + '\n'))

    emit('{"type":"INIT","sessionId":"abc"}')
    emit('{"type":"TOOL_USE","toolName":"read_file","toolId":"t1","parameters":{"path":"a.ts"}}')
    emit('{"type":"TOOL_RESULT","toolId":"t1","status":"success","output":"ok"}')
    emit('{"type":"RESULT","status":"success","stats":{"inputTokens":10,"outputTokens":5,"cachedTokens":0}}')

    // Give parser a microtask tick before process exit so task_complete is appended first
    await new Promise(r => setImmediate(r))

    // Simulate process exit
    procEmitter.emit('exit', 0, null)

    await runPromise

    const types = appended.map(e => e.type)
    expect(types).toContain('tool_call')
    expect(types).toContain('tool_result')
    expect(types).toContain('task_complete')
  })

  it('does not wire stream-json parser for non-gemini agents', async () => {
    const { session, appended } = makeFakeSession()

    const stdoutEmitter = new EventEmitter()
    const stderrEmitter = new EventEmitter()
    const procEmitter = new EventEmitter()
    const fakeProc: any = {
      stdout: stdoutEmitter,
      stderr: stderrEmitter,
      on: (e: string, fn: (...a: any[]) => void) => procEmitter.on(e, fn),
      kill: () => {},
    }

    // Use a claude-code agent — parser must NOT fire
    const fakeAgent: CodingAgent = {
      name: 'claude-code',
      model: 'claude-sonnet-4-5',
      available: async () => true,
      bootstrap: async () => {},
      start: async () => fakeProc,
      isOneShot: () => false,
    }

    const contextPacket: ContextPacket = {
      runGoal: 'g',
      taskName: 'n',
      taskId: 't1',
      taskIntent: 'do',
    }

    const runPromise = new Harness({ repoUrlPrefixFn: () => null }).run(
      fakeAgent,
      {} as any,
      session,
      makeFakeSandbox(),
      contextPacket,
      5_000,
      5_000,
    )

    await new Promise(r => setTimeout(r, 20))

    const emit = (line: string) =>
      stdoutEmitter.emit('data', Buffer.from(line + '\n'))

    // Emit gemini-format JSONL — should be ignored by non-gemini agent path
    emit('{"type":"TOOL_USE","toolName":"read_file","toolId":"t1","parameters":{"path":"a.ts"}}')
    emit('{"type":"RESULT","status":"success","stats":{"inputTokens":10,"outputTokens":5,"cachedTokens":0}}')

    await new Promise(r => setImmediate(r))

    // Process exits without task_complete (expected for non-gemini with no task_complete call)
    procEmitter.emit('exit', 0, null)

    await runPromise

    // Neither tool_call nor task_complete should appear from stream-json (no parser wired)
    const types = appended.map(e => e.type)
    expect(types).not.toContain('tool_call')
    expect(types).not.toContain('task_complete')
  })

  it('implicit-complete returns success when task_complete event present', async () => {
    // Build a fake session where isComplete() always returns false (simulates cross-process
    // reconstruction gap) but events() already contains a task_complete with source:'stream-json'.
    // This exercises the _detectImplicitComplete short-circuit rather than the normal success path.
    const appended: Array<{ type: string; payload: unknown }> = []
    const preSeededEvents: import('../../../src/runtime/session').SessionEvent[] = [
      {
        type: 'task_complete',
        payload: { source: 'stream-json', summary: 'stream done' },
        runId: 'r1',
        threadId: 't1',
        taskId: 't1',
        ts: '',
        schema_version: 1,
      },
    ]

    const session = {
      sessionId: 'r1:t1',
      runId: 'r1',
      taskId: 't1',
      threadId: 't1',
      completionSummary: '',
      failureReason: '',
      append: (type: string, payload: unknown) => {
        appended.push({ type, payload })
      },
      events: () => preSeededEvents,
      // isComplete always returns false so harness enters _detectImplicitComplete
      isComplete: () => false,
      isFailed: () => false,
      markComplete: (_summary: string) => {},
    } as unknown as import('../../../src/runtime/session').Session

    const stdoutEmitter = new EventEmitter()
    const stderrEmitter = new EventEmitter()
    const procEmitter = new EventEmitter()
    const fakeProc: any = {
      stdout: stdoutEmitter,
      stderr: stderrEmitter,
      on: (e: string, fn: (...a: any[]) => void) => procEmitter.on(e, fn),
      kill: () => {},
    }

    const fakeAgent: CodingAgent = {
      name: 'gemini',
      model: 'gemini-2.5-flash',
      available: async () => true,
      bootstrap: async () => {},
      start: async () => fakeProc,
      isOneShot: () => false,
      probeQuota: async () => false,
    }

    const contextPacket: ContextPacket = {
      runGoal: 'g',
      taskName: 'n',
      taskId: 't1',
      taskIntent: 'do',
    }

    const runPromise = new Harness({ repoUrlPrefixFn: () => null }).run(
      fakeAgent,
      {} as any,
      session,
      makeFakeSandbox(),
      contextPacket,
      5_000,
      5_000,
    )

    await new Promise(r => setTimeout(r, 20))

    // Trigger process_exit — harness sees reason='process_exit', isComplete()=false,
    // falls into _detectImplicitComplete which short-circuits on the pre-seeded event.
    procEmitter.emit('exit', 0, null)

    const result = await runPromise
    expect(result.status).toBe('success')
    expect(result.summary).toBe('[stream-json complete]')

    // run_complete must be emitted so downstream consumers (status, telemetry) see termination
    const runComplete = appended.find(e => e.type === 'run_complete')
    expect(runComplete).toBeDefined()
    expect((runComplete!.payload as any).status).toBe('success')
  })

  it('records token_usage from RESULT.stats when stream-json present', async () => {
    const { session } = makeFakeSession()

    const stdoutEmitter = new EventEmitter()
    const stderrEmitter = new EventEmitter()
    const procEmitter = new EventEmitter()
    const fakeProc: any = {
      stdout: stdoutEmitter,
      stderr: stderrEmitter,
      on: (e: string, fn: (...a: any[]) => void) => procEmitter.on(e, fn),
      kill: () => {},
    }

    const fakeAgent: CodingAgent = {
      name: 'gemini',
      model: 'gemini-2.5-flash',
      available: async () => true,
      bootstrap: async () => {},
      start: async () => fakeProc,
      isOneShot: () => false,
      probeQuota: async () => false,
    }

    const contextPacket: ContextPacket = {
      runGoal: 'g',
      taskName: 'n',
      taskId: 't1',
      taskIntent: 'do',
    }

    const runPromise = new Harness({ repoUrlPrefixFn: () => null }).run(
      fakeAgent,
      {} as any,
      session,
      makeFakeSandbox(),
      contextPacket,
      5_000,
      5_000,
    )

    // Wait for harness to call agent.start() and register stdout listener
    await new Promise(r => setTimeout(r, 20))

    const emit = (line: string) =>
      stdoutEmitter.emit('data', Buffer.from(line + '\n'))

    // Emit RESULT with stats — the stream-json branch should pick these up
    emit('{"type":"RESULT","status":"success","stats":{"inputTokens":10,"outputTokens":5,"cachedTokens":0}}')

    // Give parser a microtask tick before process exit so task_complete is appended first
    await new Promise(r => setImmediate(r))

    // Simulate process exit
    procEmitter.emit('exit', 0, null)

    await runPromise

    // Verify insertTokenUsage was called with stream-json stats (not fallback zeros)
    expect(insertTokenUsageMock).toHaveBeenCalledWith(
      'r1',
      't1',
      'subagent:gemini',
      { input_tokens: 10, output_tokens: 5, cached_tokens: 0 },
    )
  })

  it('idle watchdog does not fire when stream-json TOOL_USE events arrive within threshold', async () => {
    const { session, appended } = makeFakeSession()

    const stdoutEmitter = new EventEmitter()
    const stderrEmitter = new EventEmitter()
    const procEmitter = new EventEmitter()
    const fakeProc: any = {
      stdout: stdoutEmitter,
      stderr: stderrEmitter,
      on: (e: string, fn: (...a: any[]) => void) => procEmitter.on(e, fn),
      kill: () => {},
    }

    const fakeAgent: CodingAgent = {
      name: 'gemini',
      model: 'gemini-2.5-flash',
      available: async () => true,
      bootstrap: async () => {},
      start: async () => fakeProc,
      isOneShot: () => false,
      probeQuota: async () => false,
    }

    const contextPacket: ContextPacket = {
      runGoal: 'g',
      taskName: 'n',
      taskId: 't1',
      taskIntent: 'do',
    }

    // Tight idle threshold (300ms) — well under the 5s default. Stream-json TOOL_USE
    // events feed `session.append('tool_call', ...)`, which is what the watchdog reads
    // via `session.events().filter(e => e.type === 'tool_call')` (harness.ts:400).
    // If the watchdog correctly resets on stream-json-sourced tool_call events, the run
    // completes 'success'. Regression would surface as 'failure' with idle_timeout summary.
    const runPromise = new Harness({ repoUrlPrefixFn: () => null }).run(
      fakeAgent,
      {} as any,
      session,
      makeFakeSandbox(),
      contextPacket,
      5_000,
      300,
    )

    await new Promise(r => setTimeout(r, 20))

    const emit = (line: string) =>
      stdoutEmitter.emit('data', Buffer.from(line + '\n'))

    // Burst TOOL_USE then RESULT.success — verify run terminates 'complete', not 'idle_timeout'
    emit('{"type":"TOOL_USE","toolName":"read_file","toolId":"t1","parameters":{"path":"a.ts"}}')
    emit('{"type":"TOOL_USE","toolName":"write_file","toolId":"t2","parameters":{"path":"b.ts","content":"x"}}')
    emit('{"type":"RESULT","status":"success","stats":{"inputTokens":1,"outputTokens":1,"cachedTokens":0}}')

    await new Promise(r => setImmediate(r))

    procEmitter.emit('exit', 0, null)

    const result = await runPromise
    expect(result.status).toBe('success')
    expect(result.summary).not.toMatch(/inactivity/i)

    // Confirm tool_call events were appended (drove the watchdog reset)
    const toolCallCount = appended.filter(e => e.type === 'tool_call').length
    expect(toolCallCount).toBe(2)
  })
})

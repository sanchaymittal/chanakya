import { describe, it, expect, afterAll } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import { Harness } from '../../src/runtime/harness'
import { getRunTokenDetail, createRun, closeDb } from '../../src/memory/sqlite'
import type { CodingAgent } from '../../src/agents/index'
import type { ToolSet } from '../../src/runtime/tool-set'
import type { Session } from '../../src/runtime/session'
import type { Sandbox } from '../../src/runtime/sandbox'
import type { ContextPacket } from '../../src/types/task'
import { EventEmitter } from 'events'

// Minimal mock agent that writes Gemini-format usage to stderr and exits
function makeMockGeminiAgent(): CodingAgent {
  return {
    name: 'gemini',
    available: async () => true,
    bootstrap: async () => {},
    start: async (_sessionId, _mcpUrl, _intent, _workdir) => {
      const proc = new EventEmitter() as any
      proc.stderr = new EventEmitter()
      proc.stdout = new EventEmitter()
      proc.kill = () => {}

      // Simulate agent: writes usage to stderr, then exits
      setImmediate(() => {
        proc.stderr.emit(
          'data',
          Buffer.from(
            'Usage: promptTokenCount=1500, candidatesTokenCount=400, cachedContentTokenCount=50\n'
          )
        )
        proc.emit('exit', 0)
      })

      return proc
    },
  }
}

// Minimal mock session that immediately signals complete
function makeMockSession(runId: string, taskId: string): Session {
  let complete = false
  let summary = ''
  return {
    sessionId: `${runId}:${taskId}`,
    runId,
    taskId,
    append: () => {},
    markComplete: (s: string) => { complete = true; summary = s },
    markFailed: () => { complete = true },
    isComplete: () => complete,
    isFailed: () => false,
    get completionSummary() { return summary },
    get failureReason() { return '' },
    events: () => [],
  } as unknown as Session
}

// Minimal mock toolset (no real tools needed)
function makeMockToolSet(): ToolSet {
  return {
    definitions: () => [],
    execute: async () => '{}',
  } as unknown as ToolSet
}

// Minimal mock sandbox
function makeMockSandbox(): Sandbox {
  return {
    root: '/tmp',
    diffSinceBase: async () => '',
    commitAll: async () => {},
    push: async () => {},
    createPR: async () => ({ url: '' }),
    remove: async () => {},
  } as unknown as Sandbox
}

describe('Harness token capture', () => {
  afterAll(() => {
    closeDb()
  })

  it('captures Gemini stderr usage and stores token_usage rows', async () => {
    const runId = uuidv4()
    const taskId = uuidv4()
    createRun(runId, 'token capture test')

    const harness = new Harness()
    const session = makeMockSession(runId, taskId)

    // Agent will write usage to stderr then emit exit without calling task_complete.
    // The harness will hit the process_exit path, still running the token capture block.
    // The token_usage row will be inserted even on the process_exit path.

    const contextPacket: ContextPacket = {
      runGoal: 'test',
      taskName: 'test-task',
      taskId,
      taskIntent: 'do work',
    }

    await harness.run(
      makeMockGeminiAgent(),
      makeMockToolSet(),
      session,
      makeMockSandbox(),
      contextPacket,
      5000
    )

    const rows = getRunTokenDetail(runId)
    expect(rows).toHaveLength(2)

    const geminiRow = rows.find(r => r.source === 'subagent:gemini')
    expect(geminiRow).toBeDefined()
    expect(geminiRow.input_tokens).toBe(1500)
    expect(geminiRow.output_tokens).toBe(400)
    expect(geminiRow.cached_tokens).toBe(50)
    expect(geminiRow.task_id).toBe(taskId)

    const harnessRow = rows.find(r => r.source === 'harness')
    expect(harnessRow).toBeDefined()
    expect(harnessRow.input_tokens).toBe(0)
    expect(harnessRow.output_tokens).toBe(0)
    expect(harnessRow.cached_tokens).toBe(0)
    expect(harnessRow.task_id).toBeNull()
  })
})

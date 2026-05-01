import { describe, it, expect, afterAll, vi } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import { Harness } from '../../src/runtime/harness'
import { getRunTokenDetail, createRun, closeDb } from '../../src/memory/sqlite'
import type { CodingAgent } from '../../src/agents/index'
import type { ToolSet } from '../../src/runtime/tool-set'
import type { Session } from '../../src/runtime/session'
import type { Sandbox } from '../../src/runtime/sandbox'
import type { ContextPacket } from '../../src/types/task'
import { EventEmitter } from 'events'
import * as geminiAdapter from '../../src/adapters/gemini-adapter'
import { DEFAULT_GEMINI_MODEL } from '../../src/agents/defaults'

vi.mock('../../src/adapters/gemini-adapter')

// Minimal mock agent that exits
function makeMockGeminiAgent(): CodingAgent {
  return {
    name: 'gemini',
    model: DEFAULT_GEMINI_MODEL,
    available: async () => true,
    bootstrap: async () => {},
    start: async (_sessionId, _mcpUrl, _intent, _workdir) => {
      const proc = new EventEmitter() as any
      proc.stderr = new EventEmitter()
      proc.stdout = new EventEmitter()
      proc.kill = () => {}

      // Simulate agent exit
      setImmediate(() => {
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

  it('captures Gemini token usage from adapter and stores token_usage rows', async () => {
    const runId = uuidv4()
    const taskId = uuidv4()
    createRun(runId, 'token capture test')

    // Mock the adapter to return specific token counts
    vi.mocked(geminiAdapter.readGeminiRunTokens).mockResolvedValue({
      runId,
      startTime: new Date(),
      endTime: new Date(),
      model: 'gemini-test',
      inputTokens: 1500,
      outputTokens: 400,
      cachedTokens: 50,
      thoughtTokens: 0
    })

    const harness = new Harness()
    const session = makeMockSession(runId, taskId)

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
    expect(rows).toHaveLength(1)

    const geminiRow = rows.find(r => r.source === 'subagent:gemini')
    expect(geminiRow).toBeDefined()
    expect(geminiRow!.input_tokens).toBe(1500)
    expect(geminiRow!.output_tokens).toBe(400)
    expect(geminiRow!.cached_tokens).toBe(50)
    expect(geminiRow!.task_id).toBe(taskId)
  })
})

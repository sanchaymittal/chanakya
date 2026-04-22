/**
 * Tests that harness.ts persists agent stderr to .chanakya/runs/<runId>/stderr.log
 * as chunks arrive, so the log survives a fast/crash exit.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { Harness } from '../../src/runtime/harness'
import type { CodingAgent } from '../../src/agents/index'
import type { ToolSet } from '../../src/runtime/tool-set'
import type { Session } from '../../src/runtime/session'
import type { Sandbox } from '../../src/runtime/sandbox'
import type { ContextPacket } from '../../src/types/task'
import { EventEmitter } from 'events'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'

// Capture original cwd so we can restore after each test.
const originalCwd = process.cwd()

function makeFakeStderrAgent(stderrText: string, exitCode = 1): CodingAgent {
  return {
    name: 'fake-crash',
    available: async () => true,
    bootstrap: async () => {},
    start: async () => {
      const proc = new EventEmitter() as any
      proc.stderr = new EventEmitter()
      proc.stdout = new EventEmitter()
      proc.kill = () => {}

      setImmediate(() => {
        // Write stderr in two chunks to verify streaming (not just a one-off write).
        proc.stderr.emit('data', Buffer.from(stderrText.slice(0, Math.ceil(stderrText.length / 2))))
        proc.stderr.emit('data', Buffer.from(stderrText.slice(Math.ceil(stderrText.length / 2))))
        proc.emit('exit', exitCode)
      })

      return proc
    },
  }
}

function makeMockSession(runId: string, taskId: string): Session {
  let complete = false
  return {
    sessionId: `${runId}:${taskId}`,
    runId,
    taskId,
    append: () => {},
    markComplete: (s: string) => { complete = true },
    markFailed: () => { complete = true },
    isComplete: () => complete,
    isFailed: () => false,
    get completionSummary() { return '' },
    get failureReason() { return '' },
    events: () => [],
  } as unknown as Session
}

function makeMockToolSet(): ToolSet {
  return {
    definitions: () => [],
    execute: async () => '{}',
  } as unknown as ToolSet
}

function makeMockSandbox(root: string): Sandbox {
  return {
    root,
    diffSinceBase: async () => '',
    commitAll: async () => {},
    push: async () => {},
    createPR: async () => ({ url: '' }),
    remove: async () => {},
  } as unknown as Sandbox
}

describe('Harness stderr capture to disk', () => {
  let tmpDir: string

  beforeEach(() => {
    // Use a fresh temp directory as the "project root" so that
    // .chanakya/runs/<runId>/stderr.log is written there, not in the repo.
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-harness-test-'))
    process.chdir(tmpDir)
  })

  afterEach(() => {
    process.chdir(originalCwd)
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('writes stderr chunks to .chanakya/runs/<runId>/stderr.log', async () => {
    const runId = 'test-run-stderr-01'
    const taskId = 'test-task-01'
    const expectedStderr = 'Error: quota exhausted — please wait before retrying'

    const harness = new Harness()
    const session = makeMockSession(runId, taskId)

    const contextPacket: ContextPacket = {
      runGoal: 'test',
      taskName: 'test-task',
      taskId,
      taskIntent: 'do work',
    }

    const result = await harness.run(
      makeFakeStderrAgent(expectedStderr, 1),
      makeMockToolSet(),
      session,
      makeMockSandbox(tmpDir),
      contextPacket,
      5000
    )

    // Harness should report failure (process_exit without task_complete).
    expect(result.status).toBe('failure')

    // The stderr log must exist and contain the full stderr text.
    const stderrLogPath = path.join(tmpDir, '.chanakya', 'runs', runId, 'stderr.log')
    expect(fs.existsSync(stderrLogPath), `stderr.log not found at ${stderrLogPath}`).toBe(true)

    const logContents = fs.readFileSync(stderrLogPath, 'utf8')
    expect(logContents).toBe(expectedStderr)
  })

  it('creates an empty stderr.log when agent writes nothing to stderr', async () => {
    const runId = 'test-run-no-stderr-02'
    const taskId = 'test-task-02'

    // Agent that writes nothing to stderr and exits.
    const silentAgent: CodingAgent = {
      name: 'fake-silent',
      available: async () => true,
      bootstrap: async () => {},
      start: async () => {
        const proc = new EventEmitter() as any
        proc.stderr = new EventEmitter()
        proc.stdout = new EventEmitter()
        proc.kill = () => {}
        setImmediate(() => proc.emit('exit', 0))
        return proc
      },
    }

    const harness = new Harness()
    const session = makeMockSession(runId, taskId)

    await harness.run(
      silentAgent,
      makeMockToolSet(),
      session,
      makeMockSandbox(tmpDir),
      {
        runGoal: 'test',
        taskName: 'test-task',
        taskId,
        taskIntent: 'do work',
      },
      5000
    )

    const stderrLogPath = path.join(tmpDir, '.chanakya', 'runs', runId, 'stderr.log')
    // stderr.log is always created so tooling can rely on its presence.
    expect(fs.existsSync(stderrLogPath), `stderr.log not found at ${stderrLogPath}`).toBe(true)
    // When no stderr was produced, the file should be empty.
    expect(fs.readFileSync(stderrLogPath, 'utf8')).toBe('')
  })

  it('includes stderr text in the failure summary', async () => {
    const runId = 'test-run-stderr-summary-03'
    const taskId = 'test-task-03'
    const stderrMsg = 'CLI not found: gemini: command not found'

    const harness = new Harness()
    const session = makeMockSession(runId, taskId)

    const result = await harness.run(
      makeFakeStderrAgent(stderrMsg, 127),
      makeMockToolSet(),
      session,
      makeMockSandbox(tmpDir),
      {
        runGoal: 'test',
        taskName: 'test-task',
        taskId,
        taskIntent: 'do work',
      },
      5000
    )

    expect(result.status).toBe('failure')
    // Existing behavior: in-memory errChunks are still summarised in the failure message.
    expect(result.summary).toContain(stderrMsg)
  })

})

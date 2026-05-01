import { describe, it, expect, vi } from 'vitest'
import { Harness } from '../../src/runtime/harness'
import type { Session } from '../../src/runtime/session'
import type { CodingAgent } from '../../src/agents'
import type { ToolSet } from '../../src/runtime/tool-set'
import type { Sandbox } from '../../src/runtime/sandbox'
import { ContextPacket } from '../../src/types/task'
import { ChildProcess } from 'child_process'
import EventEmitter from 'events'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'

vi.mock('../../src/runtime/mcp-server', () => ({
  ChanakayMCPServer: class {
    async start() {
      return { url: 'http://127.0.0.1:4321' }
    }
    async stop() {}
  },
}))

function makeFakeSession(opts: { complete?: boolean; completeAfterMs?: number } = {}) {
  let _complete = opts.complete ?? false
  if (opts.completeAfterMs) setTimeout(() => { _complete = true }, opts.completeAfterMs)
  return {
    isComplete: () => _complete,
    isFailed: () => false,
    failureReason: '',
    completionSummary: 'done',
    sessionId: 'test-session',
    append: () => {},
  } as unknown as Session
}

function makeFakeProc(opts: { exitAfterMs?: number } = {}) {
  const emitter = new EventEmitter()
  if (opts.exitAfterMs) setTimeout(() => emitter.emit('exit'), opts.exitAfterMs)
  return emitter as unknown as ChildProcess
}

function makeEmptyToolset(): ToolSet {
  return {
    getTools: () => [],
    callTool: async () => 'tool_result',
    addTool: () => {},
  } as unknown as ToolSet
}

function makeFakeSandbox(): Sandbox {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-sandbox-'))
  return {
    root: dir,
    diffSinceBase: async () => '',
  } as unknown as Sandbox
}

function makeTestSession(): Session {
  return {
    sessionId: 'test-session-id',
    runId: 'test-run-id',
    taskId: 'test-task-id',
    append: vi.fn(),
    isComplete: vi.fn(() => false),
    isFailed: vi.fn(() => false),
    failureReason: '',
    completionSummary: '',
    events: vi.fn(() => []),
  } as unknown as Session
}

describe('Harness timeout', () => {
  it('returns failure when agent times out without task_complete', async () => {
    const session = makeFakeSession({ complete: false })
    const proc = makeFakeProc({ exitAfterMs: 99999 }) // never exits in time
    const harness = new Harness()
    const result = await harness['_waitForSignal'](session, proc, 200)
    expect(result.reason).toBe('timeout')
  })

  it('returns complete reason when session completes before timeout', async () => {
    const session = makeFakeSession({ completeAfterMs: 50 })
    const proc = makeFakeProc({ exitAfterMs: 99999 })
    const harness = new Harness()
    const result = await harness['_waitForSignal'](session, proc, 500)
    expect(result.reason).toBe('complete')
  })
})

describe('Harness _waitForSignal exit_code capture', () => {
  it('captures exit_code when process exits with code 7', async () => {
    const emitter = new EventEmitter()
    const proc = emitter as unknown as ChildProcess
    const session = makeFakeSession({ complete: false })
    const harness = new Harness()
    setTimeout(() => emitter.emit('exit', 7, null), 30)
    const result = await harness['_waitForSignal'](session, proc, 2000)
    expect(result.reason).toBe('process_exit')
    expect(result.exit_code).toBe(7)
    expect(result.signal).toBeNull()
  })

  it('captures signal when process is killed with SIGTERM', async () => {
    const emitter = new EventEmitter()
    const proc = emitter as unknown as ChildProcess
    const session = makeFakeSession({ complete: false })
    const harness = new Harness()
    setTimeout(() => emitter.emit('exit', null, 'SIGTERM'), 30)
    const result = await harness['_waitForSignal'](session, proc, 2000)
    expect(result.reason).toBe('process_exit')
    expect(result.exit_code).toBeNull()
    expect(result.signal).toBe('SIGTERM')
  })
})

describe('Harness bootstrap enforcement', () => {
  it('calls agent.bootstrap() before agent.start()', async () => {
    const callOrder: string[] = []
    const fakeAgent: CodingAgent = {
      name: 'fake',
      model: 'fake-model',
      available: async () => true,
      bootstrap: async () => { callOrder.push('bootstrap') },
      start: async () => {
        callOrder.push('start')
        return makeFakeProc({ exitAfterMs: 50 }) as unknown as ChildProcess
      },
    }
    const harness = new Harness()
    await harness.run(fakeAgent, makeEmptyToolset(), makeTestSession(), makeFakeSandbox(), {
      runGoal: 'test', taskName: 'test', taskId: 'tid', taskIntent: 'do work',
    })
    expect(callOrder.indexOf('bootstrap')).toBeLessThan(callOrder.indexOf('start'))
  })

  it('returns failure without spawning agent if bootstrap() throws', async () => {
    const fakeAgent: CodingAgent = {
      name: 'fake',
      model: 'fake-model',
      available: async () => true,
      bootstrap: async () => { throw new Error('mempalace MCP not configured') },
      start: vi.fn(),
    }
    const harness = new Harness()
    const result = await harness.run(fakeAgent, makeEmptyToolset(), makeTestSession(), makeFakeSandbox(), {
      runGoal: 'test', taskName: 'test', taskId: 'tid', taskIntent: 'do work',
    })
    expect(result.status).toBe('failure')
    expect(result.summary).toMatch(/mempalace MCP not configured/)
    expect(fakeAgent.start).not.toHaveBeenCalled()
  })

  it('restores transient bootstrap files before diff/result handling', async () => {
    const sandbox = makeFakeSandbox()
    const originalGemini = path.join(sandbox.root, 'GEMINI.md')
    fs.writeFileSync(originalGemini, 'original instructions')

    const session = {
      ...makeTestSession(),
      isComplete: vi.fn(() => true),
      completionSummary: 'done',
    } as unknown as Session

    const fakeAgent: CodingAgent = {
      name: 'fake',
      model: 'fake-model',
      available: async () => true,
      bootstrap: async (sandboxRoot: string) => {
        fs.writeFileSync(path.join(sandboxRoot, 'GEMINI.md'), 'temporary bootstrap')
      },
      start: async (_sessionId: string, _mcpUrl: string, _intent: string, workdir?: string) => {
        if (workdir) {
          fs.mkdirSync(path.join(workdir, '.gemini'), { recursive: true })
          fs.writeFileSync(path.join(workdir, '.gemini', 'settings.json'), '{"temp":true}')
        }
        const proc = new EventEmitter() as unknown as ChildProcess
        ;(proc as any).stderr = new EventEmitter()
        ;(proc as any).stdout = new EventEmitter()
        ;(proc as any).kill = () => {}
        return proc
      },
    }

    const harness = new Harness()
    const result = await harness.run(fakeAgent, makeEmptyToolset(), session, sandbox, {
      runGoal: 'test',
      taskName: 'test',
      taskId: 'tid',
      taskIntent: 'do work',
    })

    expect(result.status).toBe('success')
    expect(fs.readFileSync(originalGemini, 'utf8')).toBe('original instructions')
    expect(fs.existsSync(path.join(sandbox.root, '.gemini', 'settings.json'))).toBe(false)
  })
})

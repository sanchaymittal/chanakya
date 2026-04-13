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
    append: vi.fn(),
    isComplete: vi.fn(() => false),
    isFailed: vi.fn(() => false),
    failureReason: '',
    completionSummary: '',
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

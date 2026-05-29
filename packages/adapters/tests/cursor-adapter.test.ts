import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '../src/adapter.js'
import {
  buildCursorSpawnArgs,
  createCursorTranslatorState,
  CursorAgentAdapter,
  translateCursorEvent,
} from '../src/adapters/cursor.js'

function fakeChild() {
  const emitter = new EventEmitter()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const killSignals: string[] = []
  let killed = false

  const child = Object.assign(emitter, {
    stdout,
    stderr,
    get killed() { return killed },
    kill(sig: string = 'SIGTERM') {
      if (killed) return false
      killed = true
      killSignals.push(sig)
      queueMicrotask(() => emitter.emit('close', null, sig))
      return true
    },
    _killSignals: killSignals,
  })

  return child
}

type FakeChild = ReturnType<typeof fakeChild>

async function waitForSpawned(child: FakeChild): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve()
    if ((child as any)._spawned) {
      await Promise.resolve()
      return
    }
  }
  throw new Error('fake child was not spawned')
}

async function collect(adapter: CursorAgentAdapter): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of adapter.start({ intent: 'edit file', cwd: '/repo', model: 'gpt-5' })) {
    events.push(event)
    if (event.type === 'done' || event.type === 'error') break
  }
  return events
}

describe('buildCursorSpawnArgs', () => {
  it('uses documented print stream-json mode and forwards concrete model overrides', () => {
    expect(buildCursorSpawnArgs({ intent: 'hello', model: 'gpt-5' })).toEqual([
      '-p',
      '--force',
      '--output-format',
      'stream-json',
      '--model',
      'gpt-5',
      'hello',
    ])
  })

  it('does not pass --model for auto routing', () => {
    expect(buildCursorSpawnArgs({ intent: 'hello', model: 'auto' })).toEqual([
      '-p',
      '--force',
      '--output-format',
      'stream-json',
      'hello',
    ])
  })
})

describe('translateCursorEvent', () => {
  it('maps assistant deltas, tool calls, usage timing, and done', () => {
    const state = createCursorTranslatorState('auto')
    expect(translateCursorEvent({
      type: 'system',
      subtype: 'init',
      session_id: 'ses_cursor',
      model: 'GPT-5',
    }, state)).toEqual([])

    expect(translateCursorEvent({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: 'hello ' }] },
      session_id: 'ses_cursor',
    }, state)).toEqual([{ type: 'message', text: 'hello ' }])

    expect(translateCursorEvent({
      type: 'tool_call',
      subtype: 'started',
      call_id: 'call_1',
      tool_call: { readToolCall: { args: { path: 'README.md' } } },
      session_id: 'ses_cursor',
    }, state)).toEqual([{
      type: 'tool_call',
      name: 'cursor.readToolCall',
      args: { path: 'README.md' },
      callId: 'call_1',
    }])

    expect(translateCursorEvent({
      type: 'tool_call',
      subtype: 'completed',
      call_id: 'call_1',
      tool_call: {
        readToolCall: {
          args: { path: 'README.md' },
          result: { success: { content: 'text' } },
        },
      },
      session_id: 'ses_cursor',
    }, state)).toEqual([{
      type: 'tool_result',
      callId: 'call_1',
      result: { success: { content: 'text' } },
      isError: false,
    }])

    const terminal = translateCursorEvent({
      type: 'result',
      subtype: 'success',
      duration_ms: 100,
      duration_api_ms: 80,
      result: 'hello world',
      session_id: 'ses_cursor',
    }, state)

    expect(terminal).toEqual([
      {
        type: 'usage',
        sessionLevel: true,
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        cacheCreationInputTokens: 0,
        ephemeral5mInputTokens: 0,
        ephemeral1hInputTokens: 0,
        reasoningOutputTokens: 0,
        model: 'GPT-5',
        sessionId: 'ses_cursor',
        serviceTier: 'cursor',
        costUsd: 0,
        durationMs: 100,
        durationApiMs: 80,
        numTurns: 1,
      },
      { type: 'done', summary: 'hello world' },
    ])
  })

  it('maps failed tool completions and result errors', () => {
    const state = createCursorTranslatorState('gpt-5')
    expect(translateCursorEvent({
      type: 'tool_call',
      subtype: 'completed',
      call_id: 'call_e',
      tool_call: { writeToolCall: { result: { error: { message: 'denied' } } } },
    }, state)).toEqual([{
      type: 'tool_result',
      callId: 'call_e',
      result: { error: { message: 'denied' } },
      isError: true,
    }])

    expect(translateCursorEvent({
      type: 'result',
      subtype: 'error',
      error: 'rate limit reached',
    }, state)).toEqual([{
      type: 'error',
      kind: 'rate_limit',
      message: 'rate limit reached',
      retryable: true,
      retryAfterMs: 60_000,
    }])
  })
})

describe('CursorAgentAdapter', () => {
  it('spawns cursor-agent and translates stream-json output', async () => {
    const child = fakeChild()
    const adapter = new CursorAgentAdapter()
    adapter._spawn = (cmd, args, opts): any => {
      ;(child as any)._spawned = { cmd, args, opts }
      queueMicrotask(() => child.emit('spawn'))
      return child
    }
    const eventsPromise = collect(adapter)

    await waitForSpawned(child)
    child.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'ses', model: 'GPT-5' }) + '\n')
    child.stdout.write(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } }) + '\n')
    child.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', session_id: 'ses', result: 'ok' }) + '\n')
    child.emit('close', 0, null)

    const events = await eventsPromise
    expect((child as any)._spawned).toMatchObject({
      cmd: 'cursor-agent',
      args: ['-p', '--force', '--output-format', 'stream-json', '--model', 'gpt-5', 'edit file'],
      opts: expect.objectContaining({ cwd: '/repo' }),
    })
    expect(events.map((event) => event.type)).toEqual([
      'agent_init_started',
      'agent_init_ok',
      'message',
      'usage',
      'done',
    ])
    expect(events.at(-1)).toEqual({ type: 'done', summary: 'ok' })
  })
})

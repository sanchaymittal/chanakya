import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '../src/adapter.js'
import {
  buildQwenSpawnArgs,
  createQwenTranslatorState,
  QwenAgentAdapter,
  translateQwenEvent,
} from '../src/adapters/qwen.js'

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

async function collect(adapter: QwenAgentAdapter): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of adapter.start({ intent: 'inspect repo', cwd: '/repo', model: 'qwen3-coder-plus' })) {
    events.push(event)
    if (event.type === 'done' || event.type === 'error') break
  }
  return events
}

describe('buildQwenSpawnArgs', () => {
  it('uses documented headless stream-json flags and forwards model overrides', () => {
    const args = buildQwenSpawnArgs({ intent: 'hello', model: 'qwen3-coder-plus' })
    expect(args).toEqual([
      '-p',
      'hello',
      '--output-format',
      'stream-json',
      '--include-partial-messages',
      '--yolo',
      '--model',
      'qwen3-coder-plus',
    ])
  })
})

describe('translateQwenEvent', () => {
  it('maps assistant messages and success results to message, usage, done', () => {
    const state = createQwenTranslatorState('qwen3-coder-plus')
    expect(translateQwenEvent({
      type: 'system',
      subtype: 'session_start',
      session_id: 'ses_qwen',
    }, state)).toEqual([])

    expect(translateQwenEvent({
      type: 'assistant',
      session_id: 'ses_qwen',
      message: {
        content: [{ type: 'text', text: 'done text' }],
      },
    }, state)).toEqual([{ type: 'message', text: 'done text' }])

    const terminal = translateQwenEvent({
      type: 'result',
      subtype: 'success',
      session_id: 'ses_qwen',
      duration_ms: 321,
      stats: {
        models: {
          'qwen3-coder-plus': {
            tokens: {
              input: 20,
              output: 7,
              cached: 3,
              total: 27,
            },
          },
        },
      },
      response: 'done text',
    }, state)

    expect(terminal).toHaveLength(2)
    expect(terminal[0]).toMatchObject({
      type: 'usage',
      sessionLevel: true,
      inputTokens: 20,
      outputTokens: 7,
      cachedTokens: 3,
      model: 'qwen3-coder-plus',
      sessionId: 'ses_qwen',
      durationMs: 321,
      serviceTier: 'qwen',
    })
    expect(terminal[1]).toEqual({ type: 'done', summary: 'done text' })
  })

  it('maps partial deltas without duplicating the final assistant message', () => {
    const state = createQwenTranslatorState('qwen3-coder-plus')
    expect(translateQwenEvent({
      type: 'assistant',
      event: { type: 'content_block_delta', delta: { text: 'hello ' } },
    }, state)).toEqual([{ type: 'message', text: 'hello ' }])
    expect(translateQwenEvent({
      type: 'assistant',
      event: { type: 'content_block_delta', delta: { text: 'world' } },
    }, state)).toEqual([{ type: 'message', text: 'world' }])
    expect(translateQwenEvent({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'hello world' }] },
    }, state)).toEqual([])
    expect(translateQwenEvent({ type: 'result', subtype: 'success' }, state).at(-1))
      .toEqual({ type: 'done', summary: 'hello world' })
  })

  it('maps result errors to retryable rate-limit errors when quota is exhausted', () => {
    const state = createQwenTranslatorState('qwen3-coder-plus')
    const events = translateQwenEvent({
      type: 'result',
      subtype: 'error',
      error: { message: 'quota exceeded' },
    }, state)
    expect(events).toEqual([{
      type: 'error',
      kind: 'rate_limit',
      message: 'quota exceeded',
      retryable: true,
      retryAfterMs: 60_000,
    }])
  })
})

describe('QwenAgentAdapter', () => {
  it('spawns qwen and translates stream-json output', async () => {
    const child = fakeChild()
    const adapter = new QwenAgentAdapter()
    adapter._spawn = (cmd, args, opts): any => {
      ;(child as any)._spawned = { cmd, args, opts }
      queueMicrotask(() => child.emit('spawn'))
      return child
    }
    const eventsPromise = collect(adapter)

    await waitForSpawned(child)
    child.stdout.write(JSON.stringify({ type: 'system', subtype: 'session_start', session_id: 'ses' }) + '\n')
    child.stdout.write(JSON.stringify({ type: 'assistant', message: { content: 'answer' } }) + '\n')
    child.stdout.write(JSON.stringify({
      type: 'result',
      subtype: 'success',
      session_id: 'ses',
      stats: { total_tokens: 11, input_tokens: 8, output_tokens: 3 },
    }) + '\n')
    child.emit('close', 0, null)

    const events = await eventsPromise
    expect((child as any)._spawned).toMatchObject({
      cmd: 'qwen',
      args: [
        '-p',
        'inspect repo',
        '--output-format',
        'stream-json',
        '--include-partial-messages',
        '--yolo',
        '--model',
        'qwen3-coder-plus',
      ],
      opts: expect.objectContaining({ cwd: '/repo' }),
    })
    expect(events.map((event) => event.type)).toEqual([
      'agent_init_started',
      'agent_init_ok',
      'message',
      'usage',
      'done',
    ])
    expect(events.at(-1)).toEqual({ type: 'done', summary: 'answer' })
  })
})

import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '../src/adapter.js'
import { HeadlessCliAgentAdapter } from '../src/adapters/headless-cli.js'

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

function makeAdapter(child: FakeChild) {
  const adapter = new HeadlessCliAgentAdapter({
    name: 'sample-cli',
    defaultModels: ['sample-fast'],
    buildCommand: ({ intent, model }) => ({
      command: 'sample-agent',
      args: ['run', '--message', intent, ...(model ? ['--model', model] : [])],
    }),
  })

  adapter._spawn = (cmd, args, opts): any => {
    ;(child as any)._spawned = { cmd, args, opts }
    queueMicrotask(() => child.emit('spawn'))
    return child
  }

  return adapter
}

async function collect(adapter: HeadlessCliAgentAdapter): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of adapter.start({ intent: 'do work', cwd: '/repo', model: 'sample-pro' })) {
    events.push(event)
    if (event.type === 'done' || event.type === 'error') break
  }
  return events
}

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

describe('HeadlessCliAgentAdapter', () => {
  it('spawns the configured command and emits stdout lines, synthetic usage, and done', async () => {
    const child = fakeChild()
    const adapter = makeAdapter(child)
    const eventsPromise = collect(adapter)

    await waitForSpawned(child)
    child.stdout.write('first line\nsecond line\n')
    child.emit('close', 0, null)

    const events = await eventsPromise
    expect((child as any)._spawned).toMatchObject({
      cmd: 'sample-agent',
      args: ['run', '--message', 'do work', '--model', 'sample-pro'],
      opts: expect.objectContaining({ cwd: '/repo' }),
    })
    expect(events.map((e) => e.type)).toEqual([
      'agent_init_started',
      'agent_init_ok',
      'message',
      'message',
      'usage',
      'done',
    ])
    expect(events.filter((e): e is Extract<AgentEvent, { type: 'message' }> => e.type === 'message').map((e) => e.text))
      .toEqual(['first line', 'second line'])
    const usage = events.find((e): e is Extract<AgentEvent, { type: 'usage' }> => e.type === 'usage')
    expect(usage).toMatchObject({
      sessionLevel: true,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      model: 'sample-pro',
      serviceTier: 'sample-cli',
    })
    const done = events.at(-1) as Extract<AgentEvent, { type: 'done' }>
    expect(done.summary).toBe('first line\nsecond line')
  })

  it('flushes a trailing stdout line before terminal done', async () => {
    const child = fakeChild()
    const adapter = makeAdapter(child)
    const eventsPromise = collect(adapter)

    await waitForSpawned(child)
    child.stdout.write('no newline')
    child.emit('close', 0, null)

    const events = await eventsPromise
    expect(events.find((e): e is Extract<AgentEvent, { type: 'message' }> => e.type === 'message')?.text)
      .toBe('no newline')
    expect((events.at(-1) as Extract<AgentEvent, { type: 'done' }>).summary).toBe('no newline')
  })

  it('maps non-zero exit to a terminal error with stderr context', async () => {
    const child = fakeChild()
    const adapter = makeAdapter(child)
    const eventsPromise = collect(adapter)

    await waitForSpawned(child)
    child.stderr.write('auth failed\n')
    child.emit('close', 2, null)

    const events = await eventsPromise
    const usageIdx = events.findIndex((e) => e.type === 'usage')
    const errorIdx = events.findIndex((e) => e.type === 'error')
    expect(usageIdx).toBeGreaterThanOrEqual(0)
    expect(errorIdx).toBeGreaterThan(usageIdx)
    expect(events[errorIdx]).toMatchObject({
      type: 'error',
      kind: 'auth',
      message: 'sample-cli exited with code 2: auth failed',
      retryable: false,
    })
  })

  it('cancel kills the child and emits usage before cancelled terminal error', async () => {
    const child = fakeChild()
    const adapter = makeAdapter(child)
    const events: AgentEvent[] = []
    const run = (async () => {
      for await (const event of adapter.start({ intent: 'do work', cwd: '/repo' })) {
        events.push(event)
        if (event.type === 'agent_init_ok') await adapter.cancel()
        if (event.type === 'done' || event.type === 'error') break
      }
    })()

    await run
    expect(child._killSignals).toEqual(['SIGTERM'])
    const usageIdx = events.findIndex((event) => event.type === 'usage')
    const errorIdx = events.findIndex((event) => event.type === 'error')
    expect(usageIdx).toBeGreaterThanOrEqual(0)
    expect(errorIdx).toBeGreaterThan(usageIdx)
    expect(events.at(-1)).toMatchObject({
      type: 'error',
      message: 'cancelled',
      retryable: false,
    })
  })
})

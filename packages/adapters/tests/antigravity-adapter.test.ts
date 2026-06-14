import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '../src/adapter.js'
import {
  AntigravityAgentAdapter,
  buildAntigravityCommand,
} from '../src/adapters/antigravity.js'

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
  const adapter = new AntigravityAgentAdapter({ command: 'agy-test' })
  adapter._spawn = (cmd, args, opts): any => {
    ;(child as any)._spawned = { cmd, args, opts }
    queueMicrotask(() => child.emit('spawn'))
    return child
  }
  return adapter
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

async function collect(adapter: AntigravityAgentAdapter): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of adapter.start({
    intent: 'do work',
    cwd: '/repo',
    model: 'auto',
  })) {
    events.push(event)
    if (event.type === 'done' || event.type === 'error') break
  }
  return events
}

describe('buildAntigravityCommand', () => {
  it('uses the official agy print mode with unattended permissions', () => {
    const command = buildAntigravityCommand({
      intent: 'review the diff',
      cwd: '/repo',
      model: 'gemini-3.5-flash',
    }, { command: 'agy-test' })

    expect(command.command).toBe('agy-test')
    expect(command.args).toEqual([
      '--dangerously-skip-permissions',
      '--print-timeout', '30m0s',
      '--add-dir', '/repo',
      '--model', 'gemini-3.5-flash',
      '--print=review the diff',
    ])
  })

  it('omits --model for auto/default routing so agy can choose its configured default', () => {
    const command = buildAntigravityCommand({
      intent: 'hello',
      cwd: '/repo',
      model: 'auto',
    })

    expect(command.args).not.toContain('--model')
    expect(command.args).toContain('--print=hello')
  })

  it('keeps dash-prefixed prompts inside the --print value instead of as argv flags', () => {
    const command = buildAntigravityCommand({
      intent: '--not-a-real-flag',
      cwd: '/repo',
    })

    expect(command.args).toContain('--print=--not-a-real-flag')
    expect(command.args).not.toContain('--not-a-real-flag')
  })
})

describe('AntigravityAgentAdapter', () => {
  it('spawns agy and emits text output, synthetic usage, and done', async () => {
    const child = fakeChild()
    const adapter = makeAdapter(child)
    const eventsPromise = collect(adapter)

    await waitForSpawned(child)
    child.stdout.write('first line\nsecond line\n')
    child.emit('close', 0, null)

    const events = await eventsPromise
    expect((child as any)._spawned).toMatchObject({
      cmd: 'agy-test',
      args: [
        '--dangerously-skip-permissions',
        '--print-timeout', '30m0s',
        '--add-dir', '/repo',
        '--print=do work',
      ],
      opts: expect.objectContaining({ cwd: '/repo' }),
    })
    expect(events.map((event) => event.type)).toEqual([
      'agent_init_started',
      'agent_init_ok',
      'message',
      'message',
      'usage',
      'done',
    ])
    expect(events.filter((event): event is Extract<AgentEvent, { type: 'message' }> => event.type === 'message').map((event) => event.text))
      .toEqual(['first line', 'second line'])
    expect(events.find((event) => event.type === 'usage')).toMatchObject({
      sessionLevel: true,
      serviceTier: 'antigravity',
      model: 'auto',
    })
    expect(events.at(-1)).toMatchObject({
      type: 'done',
      summary: 'first line\nsecond line',
    })
  })

  it('maps auth-shaped stderr to a non-retryable auth error', async () => {
    const child = fakeChild()
    const adapter = makeAdapter(child)
    const eventsPromise = collect(adapter)

    await waitForSpawned(child)
    child.stderr.write('Please sign in to continue\n')
    child.emit('close', 1, null)

    const events = await eventsPromise
    expect(events.at(-1)).toMatchObject({
      type: 'error',
      kind: 'auth',
      message: 'antigravity exited with code 1: Please sign in to continue',
      retryable: false,
    })
  })

  it('maps zero-exit auth timeout output to a non-retryable auth error', async () => {
    const child = fakeChild()
    const adapter = makeAdapter(child)
    const eventsPromise = collect(adapter)

    await waitForSpawned(child)
    child.stdout.write('Authentication required. Please visit the URL to log in:\n')
    child.stdout.write('Waiting for authentication (timeout 30s)...\n')
    child.stdout.write('Error: authentication timed out.\n')
    child.emit('close', 0, null)

    const events = await eventsPromise
    const usageIdx = events.findIndex((event) => event.type === 'usage')
    const errorIdx = events.findIndex((event) => event.type === 'error')
    expect(usageIdx).toBeGreaterThanOrEqual(0)
    expect(errorIdx).toBeGreaterThan(usageIdx)
    expect(events.at(-1)).toMatchObject({
      type: 'error',
      kind: 'auth',
      message: 'antigravity authentication required: run `agy` interactively to sign in',
      retryable: false,
    })
    expect(events.some((event) => event.type === 'done')).toBe(false)
  })

  it('cancel kills the agy child process', async () => {
    const child = fakeChild()
    const adapter = makeAdapter(child)
    const events: AgentEvent[] = []

    for await (const event of adapter.start({ intent: 'do work', cwd: '/repo' })) {
      events.push(event)
      if (event.type === 'agent_init_ok') await adapter.cancel()
      if (event.type === 'done' || event.type === 'error') break
    }

    expect(child._killSignals).toEqual(['SIGTERM'])
    expect(events.at(-1)).toMatchObject({
      type: 'error',
      message: 'cancelled',
      retryable: false,
    })
  })
})

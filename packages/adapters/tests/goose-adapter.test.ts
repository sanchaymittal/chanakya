import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '../src/adapter.js'
import { buildGooseSpawnArgs, GooseAgentAdapter } from '../src/adapters/goose.js'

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

async function collect(adapter: GooseAgentAdapter): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of adapter.start({ intent: 'fix flaky test', cwd: '/repo', model: 'claude-4-sonnet' })) {
    events.push(event)
    if (event.type === 'done' || event.type === 'error') break
  }
  return events
}

describe('buildGooseSpawnArgs', () => {
  it('runs one no-session task through goose run and forwards model overrides', () => {
    expect(buildGooseSpawnArgs({ intent: 'hello', model: 'claude-4-sonnet' })).toEqual([
      'run',
      '--no-session',
      '--model',
      'claude-4-sonnet',
      '-t',
      'hello',
    ])
  })

  it('does not pass --model when using the configured goose model', () => {
    expect(buildGooseSpawnArgs({ intent: 'hello', model: 'configured' })).toEqual([
      'run',
      '--no-session',
      '-t',
      'hello',
    ])
  })
})

describe('GooseAgentAdapter', () => {
  it('uses the shared headless runner to emit stdout lines, usage, and done', async () => {
    const child = fakeChild()
    const adapter = new GooseAgentAdapter()
    adapter._spawn = (cmd, args, opts): any => {
      ;(child as any)._spawned = { cmd, args, opts }
      queueMicrotask(() => child.emit('spawn'))
      return child
    }

    const eventsPromise = collect(adapter)
    await waitForSpawned(child)
    child.stdout.write('Patched test\nAll set\n')
    child.emit('close', 0, null)

    const events = await eventsPromise
    expect((child as any)._spawned).toMatchObject({
      cmd: 'goose',
      args: [
        'run',
        '--no-session',
        '--model',
        'claude-4-sonnet',
        '-t',
        'fix flaky test',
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
    expect(events.at(-1)).toEqual({ type: 'done', summary: 'Patched test\nAll set' })
  })
})

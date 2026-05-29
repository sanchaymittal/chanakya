import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '../src/adapter.js'
import {
  buildOpenHandsCommand,
  OpenHandsAgentAdapter,
} from '../src/adapters/openhands.js'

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

async function collect(adapter: OpenHandsAgentAdapter): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of adapter.start({ intent: 'create tests', cwd: '/repo', model: 'gpt-4o' })) {
    events.push(event)
    if (event.type === 'done' || event.type === 'error') break
  }
  return events
}

describe('buildOpenHandsCommand', () => {
  it('runs one headless task and forwards model overrides through LLM_MODEL', () => {
    expect(buildOpenHandsCommand({
      intent: 'hello',
      model: 'gpt-4o',
      env: { PATH: '/bin' },
    })).toEqual({
      command: 'openhands',
      args: [
        '--headless',
        '--always-approve',
        '--override-with-envs',
        '-t',
        'hello',
      ],
      env: { PATH: '/bin', LLM_MODEL: 'gpt-4o' },
    })
  })

  it('uses stored OpenHands settings when the model is configured', () => {
    expect(buildOpenHandsCommand({
      intent: 'hello',
      model: 'configured',
      env: { PATH: '/bin' },
    })).toEqual({
      command: 'openhands',
      args: [
        '--headless',
        '--always-approve',
        '-t',
        'hello',
      ],
      env: { PATH: '/bin' },
    })
  })
})

describe('OpenHandsAgentAdapter', () => {
  it('uses the shared headless runner to emit stdout lines, usage, and done', async () => {
    const child = fakeChild()
    const adapter = new OpenHandsAgentAdapter()
    adapter._spawn = (cmd, args, opts): any => {
      ;(child as any)._spawned = { cmd, args, opts }
      queueMicrotask(() => child.emit('spawn'))
      return child
    }

    const eventsPromise = collect(adapter)
    await waitForSpawned(child)
    child.stdout.write('Created tests\n')
    child.emit('close', 0, null)

    const events = await eventsPromise
    expect((child as any)._spawned).toMatchObject({
      cmd: 'openhands',
      args: [
        '--headless',
        '--always-approve',
        '--override-with-envs',
        '-t',
        'create tests',
      ],
      opts: expect.objectContaining({
        cwd: '/repo',
        env: expect.objectContaining({ LLM_MODEL: 'gpt-4o' }),
      }),
    })
    expect(events.map((event) => event.type)).toEqual([
      'agent_init_started',
      'agent_init_ok',
      'message',
      'usage',
      'done',
    ])
    expect(events.at(-1)).toEqual({ type: 'done', summary: 'Created tests' })
  })
})

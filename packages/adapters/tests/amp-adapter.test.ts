import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '../src/adapter.js'
import { AmpAgentAdapter, buildAmpSpawnArgs } from '../src/adapters/amp.js'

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

async function collect(adapter: AmpAgentAdapter): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of adapter.start({ intent: 'summarize diff', cwd: '/repo', model: 'configured' })) {
    events.push(event)
    if (event.type === 'done' || event.type === 'error') break
  }
  return events
}

describe('buildAmpSpawnArgs', () => {
  it('runs one execute-mode task with unattended tool approval', () => {
    expect(buildAmpSpawnArgs({ intent: 'hello' })).toEqual([
      '--dangerously-allow-all',
      '--execute',
      'hello',
    ])
  })

  it('rejects concrete model overrides because Amp exposes mode selection through its own settings', () => {
    expect(() => buildAmpSpawnArgs({ intent: 'hello', model: 'deep' } as any))
      .toThrow(/does not accept cnk model overrides/)
  })
})

describe('AmpAgentAdapter', () => {
  it('uses the shared headless runner to emit stdout lines, usage, and done', async () => {
    const child = fakeChild()
    const adapter = new AmpAgentAdapter()
    adapter._spawn = (cmd, args, opts): any => {
      ;(child as any)._spawned = { cmd, args, opts }
      queueMicrotask(() => child.emit('spawn'))
      return child
    }

    const eventsPromise = collect(adapter)
    await waitForSpawned(child)
    child.stdout.write('README.md\nAGENTS.md\n')
    child.emit('close', 0, null)

    const events = await eventsPromise
    expect((child as any)._spawned).toMatchObject({
      cmd: 'amp',
      args: [
        '--dangerously-allow-all',
        '--execute',
        'summarize diff',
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
    expect(events.at(-1)).toEqual({ type: 'done', summary: 'README.md\nAGENTS.md' })
  })
})

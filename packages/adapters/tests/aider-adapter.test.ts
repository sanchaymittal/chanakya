import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '../src/adapter.js'
import { AiderAgentAdapter, buildAiderSpawnArgs } from '../src/adapters/aider.js'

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

async function collect(adapter: AiderAgentAdapter): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of adapter.start({ intent: 'update docs', cwd: '/repo', model: 'gpt-5' })) {
    events.push(event)
    if (event.type === 'done' || event.type === 'error') break
  }
  return events
}

describe('buildAiderSpawnArgs', () => {
  it('runs one message non-interactively and disables aider-managed commits', () => {
    expect(buildAiderSpawnArgs({ intent: 'hello', model: 'gpt-5' })).toEqual([
      '--yes-always',
      '--no-auto-commits',
      '--no-dirty-commits',
      '--model',
      'gpt-5',
      '--message',
      'hello',
    ])
  })

  it('does not pass --model when using the user configured aider model', () => {
    expect(buildAiderSpawnArgs({ intent: 'hello', model: 'configured' })).toEqual([
      '--yes-always',
      '--no-auto-commits',
      '--no-dirty-commits',
      '--message',
      'hello',
    ])
  })
})

describe('AiderAgentAdapter', () => {
  it('uses the shared headless runner to emit stdout lines, usage, and done', async () => {
    const child = fakeChild()
    const adapter = new AiderAgentAdapter()
    adapter._spawn = (cmd, args, opts): any => {
      ;(child as any)._spawned = { cmd, args, opts }
      queueMicrotask(() => child.emit('spawn'))
      return child
    }

    const eventsPromise = collect(adapter)
    await waitForSpawned(child)
    child.stdout.write('Edited README.md\nFinished\n')
    child.emit('close', 0, null)

    const events = await eventsPromise
    expect((child as any)._spawned).toMatchObject({
      cmd: 'aider',
      args: [
        '--yes-always',
        '--no-auto-commits',
        '--no-dirty-commits',
        '--model',
        'gpt-5',
        '--message',
        'update docs',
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
    expect(events.at(-1)).toEqual({ type: 'done', summary: 'Edited README.md\nFinished' })
  })
})

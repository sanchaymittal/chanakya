import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '../src/adapter.js'
import { AuggieAgentAdapter, buildAuggieSpawnArgs } from '../src/adapters/auggie.js'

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

async function collect(adapter: AuggieAgentAdapter): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of adapter.start({ intent: 'review changed files', cwd: '/repo', model: 'sonnet' })) {
    events.push(event)
    if (event.type === 'done' || event.type === 'error') break
  }
  return events
}

describe('buildAuggieSpawnArgs', () => {
  it('runs one print-mode task with quiet final output and model overrides', () => {
    expect(buildAuggieSpawnArgs({ intent: 'hello', model: 'sonnet' })).toEqual([
      '--print',
      '--quiet',
      '--allow-indexing',
      '--dont-save-session',
      '--model',
      'sonnet',
      'hello',
    ])
  })

  it('does not pass --model when using the configured Auggie model', () => {
    expect(buildAuggieSpawnArgs({ intent: 'hello', model: 'configured' })).toEqual([
      '--print',
      '--quiet',
      '--allow-indexing',
      '--dont-save-session',
      'hello',
    ])
  })
})

describe('AuggieAgentAdapter', () => {
  it('uses the shared headless runner to emit stdout lines, usage, and done', async () => {
    const child = fakeChild()
    const adapter = new AuggieAgentAdapter()
    adapter._spawn = (cmd, args, opts): any => {
      ;(child as any)._spawned = { cmd, args, opts }
      queueMicrotask(() => child.emit('spawn'))
      return child
    }

    const eventsPromise = collect(adapter)
    await waitForSpawned(child)
    child.stdout.write('Looks good\n')
    child.emit('close', 0, null)

    const events = await eventsPromise
    expect((child as any)._spawned).toMatchObject({
      cmd: 'auggie',
      args: [
        '--print',
        '--quiet',
        '--allow-indexing',
        '--dont-save-session',
        '--model',
        'sonnet',
        'review changed files',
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
    expect(events.at(-1)).toEqual({ type: 'done', summary: 'Looks good' })
  })
})

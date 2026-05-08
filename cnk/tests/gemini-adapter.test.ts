/**
 * Adapter lifecycle tests for GeminiAgentAdapter.
 * Uses _spawn injection — no real gemini binary, no vi.mock.
 *
 * Findings covered:
 *   #1  buildSpawnArgs: intent→argv injection
 *   #3  buildSpawnArgs: intent >32KB goes via stdin
 *   #4  abort during stream → child receives SIGTERM within 500ms
 *   #5  sawResult (done from result event) → child killed before generator returns
 */

import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildSpawnArgs, GeminiAgentAdapter } from '../src/adapters/gemini.js'

const INTENT_SIZE_THRESHOLD = 32 * 1024 // 32KB

// ─── fake child process factory ───────────────────────────────────────────────

function fakeChild() {
  const emitter = new EventEmitter()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const stdinWrites: string[] = []

  const stdin = {
    write(data: string, _enc?: string, cb?: () => void) {
      stdinWrites.push(data)
      if (cb) cb()
    },
    end() {},
  }

  let _killed = false
  const killSigs: string[] = []

  const child = Object.assign(emitter, {
    stdout,
    stderr,
    stdin,
    get killed() { return _killed },
    kill(sig: string = 'SIGTERM'): boolean {
      if (_killed) return false
      killSigs.push(sig)
      _killed = true
      // Emit 'close' asynchronously to simulate process exit
      queueMicrotask(() => emitter.emit('close', null, sig))
      return true
    },
    // Expose captured signals + stdin for assertions
    _killSigs: killSigs,
    _stdinWrites: stdinWrites,
    _stdout: stdout,
    _stderr: stderr,
  })

  return child
}

type FakeChild = ReturnType<typeof fakeChild>

function makeAdapter(child: FakeChild) {
  const adapter = new GeminiAgentAdapter()
  adapter._spawn = (_cmd: string, _args: string[], _opts: any): any => {
    // Emit 'spawn' asynchronously so waitForChildSpawn resolves
    queueMicrotask(() => child.emit('spawn'))
    return child
  }
  return adapter
}

// ─── finding #1 + #3: buildSpawnArgs ─────────────────────────────────────────

describe('buildSpawnArgs — intent argv injection + size (#1, #3)', () => {
  it('short normal intent → -p <intent> in args, stdinData null', () => {
    const { spawnArgs, stdinData } = buildSpawnArgs({ intent: 'list all files', model: undefined })
    const pIdx = spawnArgs.indexOf('-p')
    expect(pIdx).not.toBe(-1)
    expect(spawnArgs[pIdx + 1]).toBe('list all files')
    expect(stdinData).toBeNull()
  })

  it('intent starting with -- → NOT in args, goes via stdin', () => {
    const malicious = '--malicious-flag'
    const { spawnArgs, stdinData } = buildSpawnArgs({ intent: malicious, model: undefined })
    expect(spawnArgs.includes(malicious)).toBe(false)
    expect(stdinData).toContain(malicious)
  })

  it('intent starting with single - → via stdin', () => {
    const { spawnArgs, stdinData } = buildSpawnArgs({ intent: '-p injected', model: undefined })
    // Intent value must not appear standalone in args
    expect(spawnArgs.includes('-p injected')).toBe(false)
    expect(stdinData).toContain('-p injected')
  })

  it('intent > 32KB → via stdin, not in spawn args', () => {
    const longIntent = 'x'.repeat(INTENT_SIZE_THRESHOLD + 1)
    const { spawnArgs, stdinData } = buildSpawnArgs({ intent: longIntent, model: undefined })
    expect(spawnArgs.includes(longIntent)).toBe(false)
    expect(stdinData).toContain('x') // content is there
    expect(stdinData!.length).toBe(longIntent.length)
  })

  it('intent == 32KB boundary → via -p, not stdin', () => {
    const boundaryIntent = 'a'.repeat(INTENT_SIZE_THRESHOLD)
    const { spawnArgs, stdinData } = buildSpawnArgs({ intent: boundaryIntent, model: undefined })
    const pIdx = spawnArgs.indexOf('-p')
    expect(pIdx).not.toBe(-1)
    expect(spawnArgs[pIdx + 1]).toBe(boundaryIntent)
    expect(stdinData).toBeNull()
  })

  it('model arg included when provided', () => {
    const { spawnArgs } = buildSpawnArgs({ intent: 'hello', model: 'gemini-2.5-pro' })
    const mIdx = spawnArgs.indexOf('--model')
    expect(mIdx).not.toBe(-1)
    expect(spawnArgs[mIdx + 1]).toBe('gemini-2.5-pro')
  })

  it('--output-format stream-json always present', () => {
    const { spawnArgs } = buildSpawnArgs({ intent: 'hello', model: undefined })
    expect(spawnArgs).toContain('stream-json')
  })

  it('--yolo always present', () => {
    const { spawnArgs } = buildSpawnArgs({ intent: 'hello', model: undefined })
    expect(spawnArgs).toContain('--yolo')
  })

  it('includes --allowed-tools allowlist matching cnk worker discipline', () => {
    const { spawnArgs } = buildSpawnArgs({ intent: 'hello', model: undefined })
    // Flag should appear once, followed by 6 tool names in declared order.
    const idx = spawnArgs.indexOf('--allowed-tools')
    expect(idx).toBeGreaterThanOrEqual(0)
    expect(spawnArgs.slice(idx + 1, idx + 7)).toEqual([
      'read_file',
      'write_file',
      'glob',
      'grep_search',
      'replace',
      'run_shell_command',
    ])
  })
})

// ─── finding #4: abort during stream → child SIGTERM ────────────────────────

describe('GeminiAgentAdapter — abort propagates SIGTERM (#4)', () => {
  it('abort after agent_init_ok → child receives SIGTERM', async () => {
    const child = fakeChild()
    const adapter = makeAdapter(child)
    const ac = new AbortController()

    const events: string[] = []
    const gen = adapter.start({ intent: 'do something', cwd: '/tmp', signal: ac.signal })

    for await (const evt of gen) {
      events.push(evt.type)
      if (evt.type === 'agent_init_ok') {
        // Stream is live — abort now
        ac.abort()
      }
      if (evt.type === 'done' || evt.type === 'error') break
    }

    // Wait a tick for async kill propagation
    await new Promise((r) => setTimeout(r, 50))

    expect(events).toContain('agent_init_ok')
    expect(child._killSigs.length).toBeGreaterThan(0)
    expect(child._killSigs[0]).toBe('SIGTERM')
  })

  it('cancel() after init → child receives SIGTERM', async () => {
    const child = fakeChild()
    const adapter = makeAdapter(child)

    const events: string[] = []
    const gen = adapter.start({ intent: 'do something', cwd: '/tmp' })

    for await (const evt of gen) {
      events.push(evt.type)
      if (evt.type === 'agent_init_ok') {
        // cancel() should propagate SIGTERM
        void adapter.cancel()
      }
      if (evt.type === 'done' || evt.type === 'error') break
    }

    await new Promise((r) => setTimeout(r, 50))

    expect(child._killSigs.length).toBeGreaterThan(0)
    expect(child._killSigs[0]).toBe('SIGTERM')
  })
})

// ─── finding #5: sawResult done path → child killed ──────────────────────────

describe('GeminiAgentAdapter — sawResult path kills child (#5)', () => {
  it('result event triggers done and kills child before process exit', async () => {
    const child = fakeChild()
    const adapter = makeAdapter(child)

    const events: string[] = []
    const gen = adapter.start({ intent: 'do something', cwd: '/tmp' })

    for await (const evt of gen) {
      events.push(evt.type)
      if (evt.type === 'agent_init_ok') {
        // Feed a result event — triggers sawResult → done → child kill
        const resultLine = JSON.stringify({
          type: 'result',
          status: 'success',
          stats: { input_tokens: 10, output_tokens: 5, cached: 0 },
        })
        child._stdout.push(resultLine + '\n')
        child._stdout.push(null) // EOF stdout
        // Do NOT emit 'close' yet — verify child killed before process exits
      }
      if (evt.type === 'done' || evt.type === 'error') break
    }

    // After generator returns from 'done', child should have been killed
    await new Promise((r) => setTimeout(r, 50))

    expect(events).toContain('usage')
    expect(events).toContain('done')
    // Child must have received SIGTERM (sawResult kill) or already exited naturally
    // The key assertion: terminateChildWithGrace was called on sawResult path
    expect(child._killSigs.length).toBeGreaterThan(0)
    expect(child._killSigs[0]).toBe('SIGTERM')
  })
})

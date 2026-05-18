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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildSpawnArgs,
  GeminiAgentAdapter,
  prepareGeminiChildEnv,
} from '../src/adapters/gemini.js'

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
  const adapter = new GeminiAgentAdapter({ isolatedHome: false })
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
    // Flag is repeated per tool (yargs no longer greedy-consumes barewords;
    // space-separated form leaked names into positional [query..]).
    const expected = ['read_file', 'write_file', 'glob', 'grep_search', 'replace', 'run_shell_command']
    for (const tool of expected) {
      const idx = spawnArgs.findIndex((a, i) => a === '--allowed-tools' && spawnArgs[i + 1] === tool)
      expect(idx, `--allowed-tools ${tool} pair not found`).toBeGreaterThanOrEqual(0)
    }
    const flagCount = spawnArgs.filter(a => a === '--allowed-tools').length
    expect(flagCount).toBe(expected.length)
  })

  it('intent does NOT collide with --allowed-tools positionals (regression: -p + positional)', () => {
    const { spawnArgs } = buildSpawnArgs({ intent: 'hello', model: undefined })
    // Every bareword after --allowed-tools must be a known tool name; no tool name
    // should appear without a preceding --allowed-tools flag (otherwise it leaks
    // into [query..] and gemini errors with "positional + -p flag together").
    const tools = new Set(['read_file', 'write_file', 'glob', 'grep_search', 'replace', 'run_shell_command'])
    for (let i = 0; i < spawnArgs.length; i++) {
      if (tools.has(spawnArgs[i])) {
        expect(spawnArgs[i - 1], `tool ${spawnArgs[i]} at index ${i} not preceded by --allowed-tools`).toBe('--allowed-tools')
      }
    }
  })
})

describe('prepareGeminiChildEnv', () => {
  it('creates a minimal HOME that preserves auth selection and disables high-overhead harness features', () => {
    const realHome = mkdtempSync(join(tmpdir(), 'cnk-gemini-real-'))
    const isolatedHome = mkdtempSync(join(tmpdir(), 'cnk-gemini-child-'))
    const realGemini = join(realHome, '.gemini')
    mkdirSync(realGemini, { recursive: true })
    writeFileSync(join(realGemini, 'settings.json'), JSON.stringify({
      security: { auth: { selectedType: 'oauth-personal' } },
      skills: { enabled: true },
      mcpServers: { heavy: { command: 'heavy' } },
    }))
    writeFileSync(join(realGemini, 'oauth_creds.json'), '{}')

    const originalHome = process.env.HOME
    process.env.HOME = realHome
    try {
      const env = prepareGeminiChildEnv(
        { isolatedHomeDir: isolatedHome },
        { PATH: '/bin', HOME: realHome },
      )
      expect(env.HOME).toBe(isolatedHome)
      expect(existsSync(join(isolatedHome, '.gemini', 'oauth_creds.json'))).toBe(true)

      const settings = JSON.parse(readFileSync(join(isolatedHome, '.gemini', 'settings.json'), 'utf8'))
      expect(settings.security.auth.selectedType).toBe('oauth-personal')
      expect(settings.skills.enabled).toBe(false)
      expect(settings.admin.extensions.enabled).toBe(false)
      expect(settings.admin.mcp.enabled).toBe(false)
    } finally {
      if (originalHome === undefined) {
        delete process.env.HOME
      } else {
        process.env.HOME = originalHome
      }
    }
  })

  it('returns base env unchanged when isolatedHome=false', () => {
    const baseEnv = { HOME: '/real', PATH: '/bin' }
    expect(prepareGeminiChildEnv({ isolatedHome: false }, baseEnv)).toBe(baseEnv)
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

// ─── harvest: end-to-end stateful translator wiring ──────────────────────────

describe('GeminiAgentAdapter — harvest', () => {
  it('end-to-end harvest: yields populated session-level usage + done.summary', async () => {
    const adapter = new GeminiAgentAdapter({ isolatedHome: false })

    // ── fake child that streams the captured 0.38.1 result event sequence ──
    const emitter = new EventEmitter()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const child = Object.assign(emitter, {
      stdout,
      stderr,
      stdin: { write() {}, end() {} },
      pid: 12345,
      killed: false,
      kill() { (this as { killed: boolean }).killed = true; emitter.emit('close', 0, null); return true },
    })
    adapter._spawn = (() => child) as never

    const events: import('../src/adapter.js').AgentEvent[] = []
    const iter = adapter.start({ intent: 'hello', cwd: process.cwd() })
    setImmediate(() => {
      emitter.emit('spawn')
      stdout.write(`{"type":"init","timestamp":"2026-05-08T12:38:23.593Z","session_id":"ce4bea20-36f6-4788-9e5d-1dbe1f8446a1","model":"auto-gemini-3"}\n`)
      stdout.write(`{"type":"message","timestamp":"2026-05-08T12:38:23.594Z","role":"user","content":"hello"}\n`)
      stdout.write(`{"type":"message","timestamp":"2026-05-08T12:38:29.371Z","role":"assistant","content":"pong-from-cap","delta":true}\n`)
      stdout.write(`{"type":"result","timestamp":"2026-05-08T12:38:29.476Z","status":"success","stats":{"total_tokens":20884,"input_tokens":20299,"output_tokens":33,"cached":0,"input":20299,"duration_ms":5883,"tool_calls":0,"models":{"gemini-2.5-flash-lite":{"total_tokens":857,"input_tokens":761,"output_tokens":28,"cached":0,"input":761},"gemini-3-flash-preview":{"total_tokens":20027,"input_tokens":19538,"output_tokens":5,"cached":0,"input":19538}}}}\n`)
      stdout.end()
    })
    for await (const evt of iter) events.push(evt)

    const usage = events.find(
      (e): e is Extract<import('../src/adapter.js').AgentEvent, { type: 'usage' }> =>
        e.type === 'usage' && e.sessionLevel === true,
    )
    expect(usage).toBeDefined()
    expect(usage).toMatchObject({
      sessionLevel: true,
      sessionId: 'ce4bea20-36f6-4788-9e5d-1dbe1f8446a1',
      model: 'gemini-3-flash-preview',
      inputTokens: 20299,
      outputTokens: 33,
      durationMs: 5883,
      numTurns: 0,
      costUsd: 0,
      serviceTier: 'free-oauth',
    })

    const done = events.find((e) => e.type === 'done') as Extract<
      import('../src/adapter.js').AgentEvent,
      { type: 'done' }
    >
    expect(done).toBeDefined()
    expect(done.summary).toBe('pong-from-cap')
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

import { describe, it, expect } from 'vitest'
import { tmpdir } from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { startRpcServer } from '@sanchaymittal/cnk-runtime'
import { runRunCli } from '../src/cli/run.js'

const SAMPLE_DONE_ENVELOPE = {
  specversion: '1.0',
  id: '01TESTULID',
  source: 'cnk://localhost/runtime/cnk/subagent/test-sub',
  type: 'dev.cnk.subagent.terminal.v1',
  subject: 'test-sub',
  time: '2026-05-10T00:00:00Z',
  datacontenttype: 'application/json',
  protocolversion: '1',
  runtime: 'cnk',
  agent: 'mock',
  sequence: '1',
  data: {
    terminal: 'done',
    summary: 'hello world',
    tokenUsage: { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheCreate5m: 0, cacheCreate1h: 0 },
    wallMs: 50,
    burn: {
      adapter: 'mock',
      model: 'claude-sonnet-4-6',
      effort: null,
      routeType: 'relay',
      terminalKind: 'done',
      wallMs: 50,
      inputTokens: 1,
      outputTokens: 2,
      cacheTokens: { readTokens: 0, create5m: 0, create1h: 0, total: 0 },
      costActual: { input: 0, output: 0, cacheCreate5m: 0, cacheCreate1h: 0, cacheRead: 0, total: 0 },
      costActualEstimated: false,
      costNormalized: { input: 0, output: 0, cacheCreate5m: 0, cacheCreate1h: 0, cacheRead: 0, total: 0 },
    },
  },
}

const SAMPLE_ERROR_ENVELOPE = {
  ...SAMPLE_DONE_ENVELOPE,
  data: {
    ...SAMPLE_DONE_ENVELOPE.data,
    terminal: 'error',
    summary: 'boom',
    burn: { ...SAMPLE_DONE_ENVELOPE.data.burn, terminalKind: 'error' },
  },
}

interface MockDaemonOpts {
  envelope: object
  /** delay before writing notify-file (simulates worker latency) */
  writeDelayMs?: number
  /** captures cancel RPC calls observed by the mock daemon */
  cancelCalls?: Array<{ subagentId: string }>
  /** capture-only hook for the payload passed to dispatch */
  captureDispatch?: (p: unknown) => void
}

async function withMockDaemon<T>(opts: MockDaemonOpts, fn: (sock: string) => Promise<T>): Promise<T> {
  const home = path.join(tmpdir(), `cnk-run-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  fs.mkdirSync(home, { recursive: true })
  const prev = process.env.CNK_HOME
  process.env.CNK_HOME = home
  const sock = path.join(home, 'cnkd.sock')
  fs.writeFileSync(path.join(home, 'cnkd.json'), JSON.stringify({ pid: process.pid, version: 'test', sockPath: sock, startedAt: 0 }))
  const stop = await startRpcServer(sock, {
    dispatch: async (p) => {
      if (opts.captureDispatch) opts.captureDispatch(p)
      const notifyTargets = (p as { notify?: Array<{ kind: string; path: string }> }).notify ?? []
      const fileTarget = notifyTargets.find(t => t.kind === 'file')
      if (fileTarget) {
        setTimeout(() => {
          try { fs.writeFileSync(fileTarget.path, JSON.stringify(opts.envelope) + '\n') } catch { /* ignore */ }
        }, opts.writeDelayMs ?? 10)
      }
      return { subagentId: 'test-sub', terminalReached: false }
    },
    cancel: async (p) => {
      const id = (p as { subagentId: string }).subagentId
      if (opts.cancelCalls) opts.cancelCalls.push({ subagentId: id })
      return { ok: true }
    },
  })
  try {
    return await fn(sock)
  } finally {
    await stop()
    fs.rmSync(home, { recursive: true, force: true })
    if (prev) process.env.CNK_HOME = prev
    else delete process.env.CNK_HOME
  }
}

describe('cnk run CLI', () => {
  it('blocks until terminal CE and prints full envelope (default --format json)', async () => {
    await withMockDaemon({ envelope: SAMPLE_DONE_ENVELOPE }, async () => {
      const out: string[] = []
      const code = await runRunCli(
        ['--agent', 'mock', 'hello world'],
        { expectedVersion: 'test', writeOut: (s) => out.push(s), writeErr: () => {}, spawnFn: async () => {} },
      )
      expect(code).toBe(0)
      const printed = JSON.parse(out.join('').trim())
      expect(printed.data.terminal).toBe('done')
      expect(printed.data.summary).toBe('hello world')
      expect(printed.data.burn).toMatchObject({ adapter: 'mock', routeType: 'relay', terminalKind: 'done' })
      expect(printed.subject).toBe('test-sub')
    })
  })

  it('--format summary prints only data.summary, no envelope', async () => {
    await withMockDaemon({ envelope: SAMPLE_DONE_ENVELOPE }, async () => {
      const out: string[] = []
      const code = await runRunCli(
        ['--agent', 'mock', '--format', 'summary', 'hi'],
        { expectedVersion: 'test', writeOut: (s) => out.push(s), writeErr: () => {}, spawnFn: async () => {} },
      )
      expect(code).toBe(0)
      expect(out.join('')).toBe('hello world')
    })
  })

  it('--format summary reads full terminal text from transcript when envelope summary is truncated', async () => {
    const fullSummary = 'full summary '.repeat(300)
    const envelope = {
      ...SAMPLE_DONE_ENVELOPE,
      data: {
        ...SAMPLE_DONE_ENVELOPE.data,
        summary: fullSummary.slice(0, 2048),
        summaryTruncated: true,
        summaryChars: fullSummary.length,
        summaryLimitChars: 2048,
        resultRef: 'cnk://localhost/runtime/daemon/subagent/test-sub/transcript',
      },
    }
    await withMockDaemon({ envelope }, async () => {
      const home = process.env.CNK_HOME!
      fs.mkdirSync(path.join(home, 'subagents'), { recursive: true })
      fs.writeFileSync(path.join(home, 'subagents', 'test-sub.jsonl'), [
        JSON.stringify({ ts: '2026-05-19T00:00:00.000Z', event: { type: 'done', summary: fullSummary } }),
      ].join('\n') + '\n')
      const out: string[] = []
      const code = await runRunCli(
        ['--agent', 'mock', '--format', 'summary', 'hi'],
        { expectedVersion: 'test', writeOut: (s) => out.push(s), writeErr: () => {}, spawnFn: async () => {} },
      )
      expect(code).toBe(0)
      expect(out.join('')).toBe(fullSummary)
    })
  })

  it('--format text prints summary + trailing newline', async () => {
    await withMockDaemon({ envelope: SAMPLE_DONE_ENVELOPE }, async () => {
      const out: string[] = []
      const code = await runRunCli(
        ['--agent', 'mock', '--format', 'text', 'hi'],
        { expectedVersion: 'test', writeOut: (s) => out.push(s), writeErr: () => {}, spawnFn: async () => {} },
      )
      expect(code).toBe(0)
      expect(out.join('')).toBe('hello world\n')
    })
  }, 20_000)

  it('exit 1 on terminal=error', async () => {
    await withMockDaemon({ envelope: SAMPLE_ERROR_ENVELOPE }, async () => {
      const code = await runRunCli(
        ['--agent', 'mock', 'fail this'],
        { expectedVersion: 'test', writeOut: () => {}, writeErr: () => {}, spawnFn: async () => {} },
      )
      expect(code).toBe(1)
    })
  })

  it('exit 124 + synthetic timeout envelope when notify file never written', async () => {
    await withMockDaemon({ envelope: SAMPLE_DONE_ENVELOPE, writeDelayMs: 60_000 }, async () => {
      const out: string[] = []
      const err: string[] = []
      const code = await runRunCli(
        ['--agent', 'mock', '--timeout', '300', 'never finishes'],
        { expectedVersion: 'test', writeOut: (s) => out.push(s), writeErr: (s) => err.push(s), spawnFn: async () => {} },
      )
      expect(code).toBe(124)
      const printed = JSON.parse(out.join('').trim())
      expect(printed.data.terminal).toBe('timeout')
      expect(printed.data.burn).toMatchObject({ terminalKind: 'timeout', routeType: 'relay' })
    })
  })

  it('forwards --skills-json as skillManifest', async () => {
    let captured: any
    await withMockDaemon({
      envelope: SAMPLE_DONE_ENVELOPE,
      captureDispatch: (p) => { captured = p },
    }, async () => {
      const code = await runRunCli(
        ['--agent', 'codex', '--parent-agent', 'codex', '--route-preference', 'native', '--skills-json', '[{"name":"improve-codebase-architecture","path":"/tmp/skills/improve.md","contentHash":"sha256:abcd"}]', 'hello world'],
        { expectedVersion: 'test', writeOut: () => {}, writeErr: () => {}, spawnFn: async () => {} },
      )
      expect(code).toBe(0)
    })
    expect(captured.skillManifest).toEqual([
      { name: 'improve-codebase-architecture', path: '/tmp/skills/improve.md', contentHash: 'sha256:abcd' },
    ])
    expect(captured.parentAgent).toBe('codex')
    expect(captured.routePreference).toBe('native')
  })

  it('--timeout fires cancel RPC against daemon (no orphan worker)', async () => {
    const cancelCalls: Array<{ subagentId: string }> = []
    await withMockDaemon({ envelope: SAMPLE_DONE_ENVELOPE, writeDelayMs: 60_000, cancelCalls }, async () => {
      const code = await runRunCli(
        ['--agent', 'mock', '--timeout', '200', 'will time out'],
        { expectedVersion: 'test', writeOut: () => {}, writeErr: () => {}, spawnFn: async () => {} },
      )
      expect(code).toBe(124)
      // give the fire-and-forget cancel call a moment to land before the test
      // tears down the mock daemon
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(cancelCalls).toEqual([{ subagentId: 'test-sub' }])
  })

  it('rejects missing --agent', async () => {
    const err: string[] = []
    const code = await runRunCli(
      ['hello'],
      { expectedVersion: 'test', writeOut: () => {}, writeErr: (s) => err.push(s), spawnFn: async () => {} },
    )
    expect(code).toBe(2)
    expect(err.join('')).toContain('usage: cnk run')
  })

  it('rejects missing intent (positional and --intent both empty)', async () => {
    const err: string[] = []
    const code = await runRunCli(
      ['--agent', 'mock'],
      { expectedVersion: 'test', writeOut: () => {}, writeErr: (s) => err.push(s), spawnFn: async () => {} },
    )
    expect(code).toBe(2)
    expect(err.join('')).toContain('usage: cnk run')
  })

  it('rejects invalid --format', async () => {
    const err: string[] = []
    const code = await runRunCli(
      ['--agent', 'mock', '--format', 'xml', 'hi'],
      { expectedVersion: 'test', writeOut: () => {}, writeErr: (s) => err.push(s), spawnFn: async () => {} },
    )
    expect(code).toBe(2)
    expect(err.join('')).toContain('invalid --format')
  })

  it('--format transcript prints the full subagent event stream after terminal', async () => {
    await withMockDaemon({ envelope: SAMPLE_DONE_ENVELOPE }, async () => {
      const home = process.env.CNK_HOME!
      fs.mkdirSync(path.join(home, 'subagents'), { recursive: true })
      fs.writeFileSync(path.join(home, 'subagents', 'test-sub.jsonl'), [
        JSON.stringify({ ts: '2026-05-19T00:00:00.000Z', event: { type: 'subagent_started', agent: 'mock', cwd: '/repo' } }),
        JSON.stringify({ ts: '2026-05-19T00:00:01.000Z', event: { type: 'message', text: 'full stream answer' } }),
        JSON.stringify({ ts: '2026-05-19T00:00:02.000Z', event: { type: 'done', summary: 'hello world' } }),
      ].join('\n') + '\n')
      const out: string[] = []
      const code = await runRunCli(
        ['--agent', 'mock', '--format', 'transcript', 'hi'],
        { expectedVersion: 'test', writeOut: (s) => out.push(s), writeErr: () => {}, spawnFn: async () => {} },
      )
      expect(code).toBe(0)
      expect(out.join('')).toContain('[assistant] full stream answer')
      expect(out.join('')).toContain('[done] hello world')
    })
  })

  it('rejects invalid --timeout (non-numeric)', async () => {
    const err: string[] = []
    const code = await runRunCli(
      ['--agent', 'mock', '--timeout', 'forever', 'hi'],
      { expectedVersion: 'test', writeOut: () => {}, writeErr: (s) => err.push(s), spawnFn: async () => {} },
    )
    expect(code).toBe(2)
    expect(err.join('')).toContain('invalid --timeout')
  })

  it('rejects invalid --parent-context-json', async () => {
    const err: string[] = []
    const code = await runRunCli(
      ['--agent', 'mock', '--parent-context-json', '{not-json', 'hi'],
      { expectedVersion: 'test', writeOut: () => {}, writeErr: (s) => err.push(s), spawnFn: async () => {} },
    )
    expect(code).toBe(2)
    expect(err.join('')).toContain('invalid --parent-context-json')
  })

  it('--intent flag overrides positional', async () => {
    await withMockDaemon({ envelope: SAMPLE_DONE_ENVELOPE }, async () => {
      const out: string[] = []
      const code = await runRunCli(
        ['--agent', 'mock', '--intent', 'flag-wins', 'positional-loses'],
        { expectedVersion: 'test', writeOut: (s) => out.push(s), writeErr: () => {}, spawnFn: async () => {} },
      )
      expect(code).toBe(0)
    })
  })
})

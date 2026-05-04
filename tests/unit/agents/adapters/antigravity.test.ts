// tests/unit/agents/adapters/antigravity.test.ts
import { describe, it, expect, vi } from 'vitest'
import { AntigravityAgentAdapter } from '../../../../src/agents/adapters/antigravity'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'

vi.mock('@sanchaymittal/antigravity-cli/src/agent', () => ({
  runAgent: vi.fn(async (ctx: any, intent: string, modelEnum: string, mcpData: any, opts: any) => {
    opts.logger.write('planning the task\n')
    opts.logger.write('executing tool 1\n')
    return { done: true }
  }),
}))
vi.mock('@sanchaymittal/antigravity-cli/src/sidecar/discovery', () => ({
  discoverSidecar: vi.fn(async () => ({ port: 1234, csrfToken: 'csrf', certPath: null, timestamp: Date.now() })),
}))
vi.mock('@sanchaymittal/antigravity-cli/src/sidecar/usage', () => ({
  snapshotUsage: vi.fn(async () => ({ requests: 0 })),
  diffUsage: vi.fn(() => ({ requests: 1 })),
  persistRunUsage: vi.fn(async () => {}),
  loadHistory: vi.fn(async () => []),
}))
vi.mock('@sanchaymittal/antigravity-cli/src/mcp/client', () => ({
  initMcpServers: vi.fn(async () => ({ tools: [], clients: new Map() })),
  shutdownMcpServers: vi.fn(async () => {}),
}))
vi.mock('@sanchaymittal/antigravity-cli/src/models', () => ({
  MODEL_MAP: {
    'antigravity-gemini-3-flash': { value: 'MODEL_PLACEHOLDER_M18' }, // CI-allow-literal
    'antigravity-claude-sonnet-4-6': { value: 'MODEL_PLACEHOLDER_M19' }, // CI-allow-literal
    'antigravity-gpt-oss-20b': { value: 'MODEL_PLACEHOLDER_M20' }, // CI-allow-literal
  },
  resolveModel: vi.fn((id: string) => ({ value: 'MODEL_PLACEHOLDER_M18' })),
  DEFAULT_MODEL_KEY: 'antigravity-gemini-3-flash', // CI-allow-literal
}))

describe('AntigravityAgentAdapter', () => {
  it('has name "antigravity"', () => {
    expect(new AntigravityAgentAdapter({}).name).toBe('antigravity')
  })

  it('supportedModels returns multi-family list (gemini + claude + gpt-oss)', () => {
    const ms = new AntigravityAgentAdapter({}).supportedModels()
    expect(ms.some(m => m.startsWith('antigravity-gemini-'))).toBe(true) // CI-allow-literal
    expect(ms.some(m => m.startsWith('antigravity-claude-'))).toBe(true) // CI-allow-literal
    expect(ms.some(m => m.startsWith('antigravity-gpt-'))).toBe(true) // CI-allow-literal
  })
})

describe('AntigravityAgentAdapter MCP injection', () => {
  it('writes .ag/mcp.json with chanakya remote URL before run', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ag-mcp-test-'))
    try {
      const a = new AntigravityAgentAdapter({})
      // _writeMcpConfig is internal; expose for test.
      await (a as any)._writeMcpConfig(tmpRoot, 'http://127.0.0.1:55555/mcp')
      const content = JSON.parse(await fs.readFile(path.join(tmpRoot, '.ag', 'mcp.json'), 'utf8'))
      expect(content.mcpServers?.chanakya?.type).toBe('http')
      expect(content.mcpServers?.chanakya?.url).toBe('http://127.0.0.1:55555/mcp')
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it('restores or removes .ag/mcp.json at end', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ag-mcp-test-'))
    try {
      const a = new AntigravityAgentAdapter({})
      await (a as any)._writeMcpConfig(tmpRoot, 'http://x')
      await (a as any)._restoreMcpConfig(tmpRoot)
      // File should be absent (no original existed).
      await expect(fs.access(path.join(tmpRoot, '.ag', 'mcp.json'))).rejects.toThrow()
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })
})

describe('AntigravityAgentAdapter.start', () => {
  it('streams message events from logger.write + terminal done', async () => {
    const a = new AntigravityAgentAdapter({})
    const events: any[] = []
    for await (const e of a.start({
      intent: 'do X',
      model: 'antigravity-gemini-3-flash',
      sandboxRoot: '/tmp/sandbox',
    })) {
      events.push(e)
    }
    expect(events.filter(e => e.type === 'message')).toHaveLength(2)
    expect(events.find(e => e.type === 'done')).toBeTruthy()
  })

  // F2: assert init events fire in the correct order at the head of the stream.
  // Head-of-stream (not full-sequence) because antigravity logger.write emits
  // a variable number of message events depending on runAgent's mocked
  // turn count; locking the exact tail would couple this test to mock cadence.
  it('emits agent_init_started → agent_init_ok before any payload events', async () => {
    const a = new AntigravityAgentAdapter({})
    const events: any[] = []
    for await (const e of a.start({
      intent: 'do X',
      model: 'antigravity-gemini-3-flash',
      sandboxRoot: '/tmp/sandbox',
    })) {
      events.push(e)
    }
    const types = events.map(e => e.type)
    expect(types[0]).toBe('agent_init_started')
    expect(types[1]).toBe('agent_init_ok')
    const initOkIdx = types.indexOf('agent_init_ok')
    expect(types.slice(0, initOkIdx)).not.toContain('agent_init_failed')
    expect(types.slice(0, initOkIdx)).not.toContain('error')
  })

  it('cancel() interrupts the run on next logger.write', async () => {
    const { runAgent } = await import('@sanchaymittal/antigravity-cli/src/agent')
    ;(runAgent as any).mockImplementationOnce(async (ctx: any, intent: string, modelEnum: string, mcpData: any, opts: any) => {
      for (let i = 0; i < 100; i++) {
        // logger.write throws if cancelled, propagating to the catch in start()
        opts.logger.write(`turn ${i}\n`)
        await new Promise(r => setTimeout(r, 5))
      }
      return { done: true }
    })

    const a = new AntigravityAgentAdapter({})
    const events: any[] = []
    const it = a.start({
      intent: 'long', model: 'antigravity-gemini-3-flash', sandboxRoot: '/tmp/sandbox',
    })[Symbol.asyncIterator]()
    // Drain a few then cancel
    for (let i = 0; i < 3; i++) {
      const { value } = await it.next()
      events.push(value)
    }
    await a.cancel()
    // Drain remaining
    for await (const e of { [Symbol.asyncIterator]: () => it } as any) {
      events.push(e)
    }
    expect(events.find(e => e.type === 'error' && /cancelled/i.test(e.message))).toBeTruthy()
  })
})

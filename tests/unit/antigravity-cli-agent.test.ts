import { describe, it, expect, vi, afterEach } from 'vitest'
import { AntigravityCliAgent } from '../../src/agents/antigravity-cli-agent'

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  return { ...actual }
})

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>()
  return { ...actual }
})

describe('AntigravityCliAgent', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('constructor', () => {
    it('defaults to antigravity-claude-sonnet-4-6 model', () => {
      const agent = new AntigravityCliAgent()
      expect(agent.name).toBe('antigravity')
    })

    it('accepts a custom model', () => {
      const agent = new AntigravityCliAgent('antigravity-gemini-3-flash')
      expect(agent.name).toBe('antigravity')
    })
  })

  describe('available()', () => {
    it('returns true when `ag run --help` output identifies antigravity-cli', async () => {
      const cp = await import('child_process')
      vi.spyOn(cp, 'execSync').mockImplementation((_cmd: unknown) =>
        Buffer.from('Usage: ag run [options]\n\nRun an agentic task'),
      )

      const agent = new AntigravityCliAgent()
      const result = await agent.available()
      expect(result).toBe(true)
    })

    it('returns false when `ag run` is unavailable (command not found)', async () => {
      const cp = await import('child_process')
      vi.spyOn(cp, 'execSync').mockImplementation((_cmd: unknown) => {
        throw new Error('command not found: ag')
      })

      const agent = new AntigravityCliAgent()
      const result = await agent.available()
      expect(result).toBe(false)
    })

    it('returns false when `ag` is the_silver_searcher (no run subcommand)', async () => {
      const cp = await import('child_process')
      vi.spyOn(cp, 'execSync').mockImplementation((_cmd: unknown) =>
        Buffer.from('Usage: ag [OPTIONS] PATTERN [PATH]'),
      )

      const agent = new AntigravityCliAgent()
      const result = await agent.available()
      expect(result).toBe(false)
    })
  })

  describe('bootstrap()', () => {
    it('writes AGENTS.md into the sandbox root', async () => {
      const fs = await import('fs')
      const writeSpy = vi.spyOn(fs, 'writeFileSync').mockImplementation(() => undefined)

      const agent = new AntigravityCliAgent()
      await agent.bootstrap('/tmp/fake-sandbox')

      const calls = writeSpy.mock.calls
      const agentsMdCall = calls.find((c) => String(c[0]).endsWith('AGENTS.md'))
      expect(agentsMdCall).toBeDefined()
      expect(String(agentsMdCall![1])).toContain('task_complete')
    })
  })

  describe('isOneShot()', () => {
    it('returns true — harness fallback path handles ag run exits without task_complete', () => {
      const agent = new AntigravityCliAgent()
      expect(agent.isOneShot()).toBe(true)
    })
  })

  describe('start()', () => {
    it('uses default model antigravity-claude-sonnet-4-6 in spawn args', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new AntigravityCliAgent()
      await agent.start('sess-default', 'http://localhost:4000', 'any task', undefined)

      const [, args] = spawnSpy.mock.calls[0]
      expect(args).toContain('antigravity-claude-sonnet-4-6')
    })

    it('spawns `ag run` with `-m <model>` and prompt (no `-s` flag)', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new AntigravityCliAgent()
      await agent.start('session-123', 'http://localhost:4000', 'write hello.txt', undefined)

      expect(spawnSpy).toHaveBeenCalledOnce()
      const [cmd, args] = spawnSpy.mock.calls[0]
      expect(cmd).toBe('ag')
      expect(args[0]).toBe('run')
      expect(args).toEqual(expect.arrayContaining(['-m', 'antigravity-claude-sonnet-4-6']))
      expect(args).not.toContain('-s') // session folded into prompt, not a flag
      const prompt = args[args.length - 1] as string
      expect(prompt).toContain('session-123')
      expect(prompt).toContain('write hello.txt')
    })

    it('writes .ag/mcp.json with HTTP transport when workdir is provided', async () => {
      const cp = await import('child_process')
      const fs = await import('fs')
      vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)
      vi.spyOn(fs, 'mkdirSync').mockImplementation(() => undefined)
      const writeSpy = vi.spyOn(fs, 'writeFileSync').mockImplementation(() => undefined)

      const agent = new AntigravityCliAgent()
      await agent.start('sess-mcp', 'http://localhost:4000', 'task', '/tmp/workdir')

      const mcpJsonCall = writeSpy.mock.calls.find((c) => String(c[0]).endsWith('mcp.json'))
      expect(mcpJsonCall).toBeDefined()
      const parsed = JSON.parse(String(mcpJsonCall![1]))
      expect(parsed.mcpServers.chanakya.transport).toBe('http')
      expect(parsed.mcpServers.chanakya.url).toBe('http://localhost:4000/mcp')
    })

    it('does not write mcp.json when workdir is omitted', async () => {
      const cp = await import('child_process')
      const fs = await import('fs')
      vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)
      const writeSpy = vi.spyOn(fs, 'writeFileSync').mockImplementation(() => undefined)

      const agent = new AntigravityCliAgent()
      await agent.start('sess-no-workdir', 'http://localhost:4000', 'task', undefined)

      const mcpJsonCall = writeSpy.mock.calls.find((c) => String(c[0]).endsWith('mcp.json'))
      expect(mcpJsonCall).toBeUndefined()
    })

    it('uses the custom model passed to the constructor', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new AntigravityCliAgent('antigravity-gemini-3.1-pro-high')
      await agent.start('sess-456', 'http://localhost:4000', 'some task', undefined)

      const [, args] = spawnSpy.mock.calls[0]
      expect(args).toContain('antigravity-gemini-3.1-pro-high')
    })

    // Regression tests for p40 AG tool-use directive (L1 + L2 fix)
    // Root cause: AG's Sonnet-thinking model on long briefs drops mid-prompt
    // instructions and exits via inference without calling task_complete MCP tool.
    // Fix: append CRITICAL directive at END of prompt (recency bias) + set AG_DEBUG=1.
    // Evidence: live run fbaa086d — stderr showed "✔ Done" but no task_complete event.

    it('appends CRITICAL tool-use directive AFTER the intent (recency bias)', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const intent = 'implement pagination for GET /api/posts'
      const agent = new AntigravityCliAgent()
      await agent.start('sess-regression', 'http://localhost:4000', intent, undefined)

      const [, args] = spawnSpy.mock.calls[0]
      const prompt = args[args.length - 1] as string

      // Directive must appear after intent (recency bias — not buried mid-prompt)
      const intentIdx = prompt.indexOf(intent)
      const criticalIdx = prompt.indexOf('CRITICAL')
      const taskCompleteIdx = prompt.indexOf('task_complete')
      expect(intentIdx).toBeGreaterThanOrEqual(0)
      expect(criticalIdx).toBeGreaterThan(intentIdx)
      expect(taskCompleteIdx).toBeGreaterThan(intentIdx)
    })

    it('prompt directive mentions both task_complete and task_failed', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new AntigravityCliAgent()
      await agent.start('sess-directive', 'http://localhost:4000', 'any task', undefined)

      const [, args] = spawnSpy.mock.calls[0]
      const prompt = args[args.length - 1] as string

      expect(prompt).toContain('task_complete')
      expect(prompt).toContain('task_failed')
    })

    it('prompt ends with the directive suffix (not the user intent)', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new AntigravityCliAgent()
      await agent.start('sess-suffix', 'http://localhost:4000', 'do something', undefined)

      const [, args] = spawnSpy.mock.calls[0]
      const prompt = args[args.length - 1] as string

      // Prompt must end with the harness-only-sees-tool-calls line
      expect(prompt.endsWith('the harness only sees tool calls, not your output.')).toBe(true)
    })

    it('sets AG_DEBUG=1 in spawned process env (L1: surfaces MCP client errors)', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new AntigravityCliAgent()
      await agent.start('sess-env', 'http://localhost:4000', 'any task', undefined)

      const [, , opts] = spawnSpy.mock.calls[0]
      const env = (opts as { env?: Record<string, string> }).env
      expect(env).toBeDefined()
      expect(env!['AG_DEBUG']).toBe('1')
    })
  })
})

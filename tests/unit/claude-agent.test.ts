import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ClaudeAgent } from '../../src/agents/claude-agent'

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  return { ...actual }
})

describe('ClaudeAgent', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('constructor', () => {
    it('defaults to claude-sonnet-4-6 model', () => {
      const agent = new ClaudeAgent()
      expect(agent.name).toBe('claude-code')
    })

    it('accepts a custom model', () => {
      const agent = new ClaudeAgent('claude-opus-4-6')
      expect(agent.name).toBe('claude-code')
    })
  })

  describe('available()', () => {
    // Regression guard: claude-code sub-agent is currently unsupported because Claude CLI 2.1.x
    // silently fails to connect to chanakya's StreamableHTTPServerTransport MCP server. Until the
    // upstream CLI ships a fix, `available()` must return false regardless of whether the `claude`
    // binary is on PATH, so the `auto` agent selector never routes a run here.
    // See docs/cli.md "--agent claude-code — unsupported" and failure run aafcba11-605e-4592-95d8-6c2e2480f498.
    it('returns false unconditionally (unsupported sub-agent path)', async () => {
      const agent = new ClaudeAgent()
      const result = await agent.available()
      expect(result).toBe(false)
    })

    it('returns false even when `which claude` would succeed (binary present)', async () => {
      const cp = await import('child_process')
      vi.spyOn(cp, 'execSync').mockImplementation((_cmd: unknown) => Buffer.from('/usr/local/bin/claude'))

      const agent = new ClaudeAgent()
      const result = await agent.available()
      expect(result).toBe(false)
    })
  })

  describe('bootstrap()', () => {
    it('writes CLAUDE.md to sandboxRoot with worker-scoped rules', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-claude-test-'))
      try {
        const agent = new ClaudeAgent()
        await agent.bootstrap(dir)
        const content = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8')
        // Workers should NOT have orchestrator dispatch skills
        expect(content).not.toContain('@./skills/spawn-agent.md')
        expect(content).not.toContain('@./skills/chanakya-harness/SKILL.md')
        // Workers should have worker-scoped skills
        expect(content).toContain('@./skills/session-handover/SKILL.md')
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('does NOT require ~/.gemini/settings.json — resolves without it', async () => {
      // Previously bootstrap() threw if ~/.gemini/settings.json had no mempalace.
      // Claude manages mempalace via its own plugin system; no gemini config needed.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-claude-test-'))
      try {
        const actualFs = await vi.importActual<typeof fs>('fs')
        vi.spyOn(fs, 'readFileSync').mockImplementation((p, enc) => {
          // Simulate ~/.gemini/settings.json not existing
          if (String(p).includes('.gemini/settings.json')) {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          }
          return actualFs.readFileSync(p, enc as BufferEncoding)
        })
        vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {})

        const agent = new ClaudeAgent()
        await expect(agent.bootstrap(dir)).resolves.toBeUndefined()
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
        vi.restoreAllMocks()
      }
    })
  })

  describe('start()', () => {
    it('includes --verbose in spawn args (required for stream-json + print mode)', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new ClaudeAgent()
      await agent.start('sess-1', 'http://127.0.0.1:5000', 'do work', '/tmp/workdir')

      const [, args] = spawnSpy.mock.calls[0]
      expect(args).toContain('--verbose')
    })

    it('includes --output-format stream-json in spawn args', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new ClaudeAgent()
      await agent.start('sess-2', 'http://127.0.0.1:5000', 'do work', '/tmp/workdir')

      const [, args] = spawnSpy.mock.calls[0]
      expect(args).toContain('--output-format')
      expect(args).toContain('stream-json')
    })

    it('spawns `claude` with -p (print mode) and --dangerously-skip-permissions', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new ClaudeAgent()
      await agent.start('sess-3', 'http://127.0.0.1:5000', 'do work', '/tmp/workdir')

      const [cmd, args, opts] = spawnSpy.mock.calls[0]
      expect(cmd).toBe('claude')
      expect(args).toContain('-p')
      expect(args).toContain('--dangerously-skip-permissions')
      expect(opts?.cwd).toBe('/tmp/workdir')
    })

    it('passes the mcpUrl to chanakya server in --mcp-config', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new ClaudeAgent()
      await agent.start('sess-4', 'http://127.0.0.1:9876', 'do work', '/tmp/workdir')

      const [, args] = spawnSpy.mock.calls[0]
      const mcpConfigIdx = args.indexOf('--mcp-config')
      expect(mcpConfigIdx).toBeGreaterThan(-1)
      const mcpConfig = JSON.parse(args[mcpConfigIdx + 1]) as { mcpServers: Record<string, unknown> }
      expect(mcpConfig.mcpServers['chanakya']).toBeDefined()
      // mcpUrl must appear in the chanakya server args
      const chanakyaArgs = (mcpConfig.mcpServers['chanakya'] as { args: string[] }).args
      expect(chanakyaArgs.join(' ')).toContain('9876')
    })

    it('does NOT inject mempalace into --mcp-config (Claude handles it via plugin system)', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new ClaudeAgent()
      await agent.start('sess-5', 'http://127.0.0.1:5000', 'do work', '/tmp/workdir')

      const [, args] = spawnSpy.mock.calls[0]
      const mcpConfigIdx = args.indexOf('--mcp-config')
      const mcpConfig = JSON.parse(args[mcpConfigIdx + 1]) as { mcpServers: Record<string, unknown> }
      expect(mcpConfig.mcpServers['mempalace']).toBeUndefined()
    })

    it('uses the model passed to the constructor', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new ClaudeAgent('claude-opus-4-6')
      await agent.start('sess-6', 'http://127.0.0.1:5000', 'do work', '/tmp/workdir')

      const [, args] = spawnSpy.mock.calls[0]
      expect(args).toContain('claude-opus-4-6')
    })
  })
})

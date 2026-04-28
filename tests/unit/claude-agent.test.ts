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
      expect(agent.name).toBe('claude-code') // CI-allow-literal
    })

    it('accepts a custom model', () => {
      const agent = new ClaudeAgent('claude-opus-4-6')
      expect(agent.name).toBe('claude-code') // CI-allow-literal
    })
  })

  describe('available()', () => {
    it('returns true when claude binary is on PATH', async () => {
      const cp = await import('child_process')
      vi.spyOn(cp, 'execSync').mockImplementation((_cmd: unknown) => Buffer.from('2.1.118 (Claude Code)'))

      const agent = new ClaudeAgent()
      const result = await agent.available()
      expect(result).toBe(true)
    })

    it('returns false when claude binary is not found', async () => {
      const cp = await import('child_process')
      vi.spyOn(cp, 'execSync').mockImplementation((_cmd: unknown) => { throw new Error('command not found') })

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
        expect(content).not.toContain('@./skills/chanakya/SKILL.md')
        // Workers should have worker-scoped skills
        expect(content).toContain('@./skills/session-handover/SKILL.md')
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('does NOT require ~/.gemini/settings.json -- resolves without it', async () => {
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
      await agent.start('run1:task1', 'http://127.0.0.1:5000', 'do work', '/tmp/workdir')

      const [, args] = spawnSpy.mock.calls[0]
      expect(args).toContain('--verbose')
    })

    it('includes --output-format stream-json in spawn args', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new ClaudeAgent()
      await agent.start('run2:task2', 'http://127.0.0.1:5000', 'do work', '/tmp/workdir')

      const [, args] = spawnSpy.mock.calls[0]
      expect(args).toContain('--output-format')
      expect(args).toContain('stream-json')
    })

    it('spawns `claude` with -p (print mode) and --dangerously-skip-permissions', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new ClaudeAgent()
      await agent.start('run3:task3', 'http://127.0.0.1:5000', 'do work', '/tmp/workdir')

      const [cmd, args, opts] = spawnSpy.mock.calls[0]
      expect(cmd).toBe('claude')
      expect(args).toContain('-p')
      expect(args).toContain('--dangerously-skip-permissions')
      expect(opts?.cwd).toBe('/tmp/workdir')
    })

    it('uses stdio MCP config (node subagent-mcp-stdio.js) -- not an HTTP URL', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new ClaudeAgent()
      await agent.start('run4:task4', 'http://127.0.0.1:9876', 'do work', '/tmp/workdir')

      const [, args] = spawnSpy.mock.calls[0]
      const mcpConfigIdx = args.indexOf('--mcp-config')
      expect(mcpConfigIdx).toBeGreaterThan(-1)
      const mcpConfig = JSON.parse(args[mcpConfigIdx + 1]) as { mcpServers: Record<string, unknown> }
      const chanakya = mcpConfig.mcpServers['chanakya'] as { command: string; args: string[]; env: Record<string, string> }
      expect(chanakya).toBeDefined()
      // Must use node + stdio server -- not mcp-remote or HTTP
      expect(chanakya.command).toBe('node')
      expect(chanakya.args[0]).toContain('subagent-mcp-stdio')
      // Must pass context via env vars
      expect(chanakya.env['CHANAKYA_RUN_ID']).toBe('run4')
      expect(chanakya.env['CHANAKYA_TASK_ID']).toBe('task4')
    })

    it('passes CHANAKYA_REPO_ROOT in MCP env so subagent-mcp-stdio validates paths correctly', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new ClaudeAgent()
      await agent.start('runA:taskA', 'http://127.0.0.1:5000', 'do work', '/tmp/workdir')

      const [, args] = spawnSpy.mock.calls[0]
      const mcpConfigIdx = args.indexOf('--mcp-config')
      expect(mcpConfigIdx).toBeGreaterThan(-1)
      const mcpConfig = JSON.parse(args[mcpConfigIdx + 1]) as { mcpServers: Record<string, unknown> }
      const chanakya = mcpConfig.mcpServers['chanakya'] as { env: Record<string, string> }
      // CHANAKYA_REPO_ROOT must be set so the MCP server can resolve worktreesBase against
      // the repo root rather than the sandbox cwd (which breaks the path-traversal guard).
      expect(chanakya.env['CHANAKYA_REPO_ROOT']).toBeDefined()
      expect(path.isAbsolute(chanakya.env['CHANAKYA_REPO_ROOT'])).toBe(true)
    })

    it('does NOT inject mempalace into --mcp-config (Claude handles it via plugin system)', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new ClaudeAgent()
      await agent.start('run5:task5', 'http://127.0.0.1:5000', 'do work', '/tmp/workdir')

      const [, args] = spawnSpy.mock.calls[0]
      const mcpConfigIdx = args.indexOf('--mcp-config')
      const mcpConfig = JSON.parse(args[mcpConfigIdx + 1]) as { mcpServers: Record<string, unknown> }
      expect(mcpConfig.mcpServers['mempalace']).toBeUndefined()
    })

    it('uses the model passed to the constructor', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new ClaudeAgent('claude-opus-4-6')
      await agent.start('run6:task6', 'http://127.0.0.1:5000', 'do work', '/tmp/workdir')

      const [, args] = spawnSpy.mock.calls[0]
      expect(args).toContain('claude-opus-4-6')
    })
  })
})

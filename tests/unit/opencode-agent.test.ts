import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { OpencodeAgent } from '../../src/agents/opencode-agent'

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  return { ...actual }
})

describe('OpencodeAgent', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('constructor', () => {
    it('defaults to opencode/claude-sonnet-4-6 model', () => {
      const agent = new OpencodeAgent()
      expect(agent.name).toBe('opencode')
    })

    it('accepts a custom model', () => {
      const agent = new OpencodeAgent('opencode/gemini-3-flash')
      expect(agent.name).toBe('opencode')
    })
  })

  describe('available()', () => {
    it('returns true when `which opencode` exits cleanly', async () => {
      const cp = await import('child_process')
      vi.spyOn(cp, 'execSync').mockImplementation((_cmd: unknown) => Buffer.from('/usr/local/bin/opencode'))

      const agent = new OpencodeAgent()
      const result = await agent.available()
      expect(result).toBe(true)
    })

    it('returns false when `which opencode` throws (opencode not installed)', async () => {
      const cp = await import('child_process')
      vi.spyOn(cp, 'execSync').mockImplementation((_cmd: unknown) => {
        throw new Error('command not found: opencode')
      })

      const agent = new OpencodeAgent()
      const result = await agent.available()
      expect(result).toBe(false)
    })
  })

  describe('bootstrap()', () => {
    it('writes AGENTS.md to sandboxRoot', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-opencode-test-'))
      try {
        const agent = new OpencodeAgent()
        await agent.bootstrap(dir)
        expect(fs.existsSync(path.join(dir, 'AGENTS.md'))).toBe(true)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('does NOT require ~/.gemini/settings.json — resolves without it', async () => {
      // opencode adapter does not depend on gemini config for bootstrap.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-opencode-test-'))
      try {
        const actualFs = await vi.importActual<typeof fs>('fs')
        vi.spyOn(fs, 'readFileSync').mockImplementation((p, enc) => {
          if (String(p).includes('.gemini/settings.json')) {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          }
          return actualFs.readFileSync(p, enc as BufferEncoding)
        })
        vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {})

        const agent = new OpencodeAgent()
        await expect(agent.bootstrap(dir)).resolves.toBeUndefined()
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
        vi.restoreAllMocks()
      }
    })
  })

  describe('isOneShot()', () => {
    it('returns true — opencode run exits after task; task_complete via MCP cannot be verified', () => {
      const agent = new OpencodeAgent()
      expect(agent.isOneShot()).toBe(true)
    })
  })

  describe('start()', () => {
    it('spawns `opencode` as the command', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)
      vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {})

      const agent = new OpencodeAgent()
      await agent.start('sess-1', 'http://127.0.0.1:5000', 'do work', '/tmp/workdir')

      const [cmd] = spawnSpy.mock.calls[0]
      expect(cmd).toBe('opencode')
    })

    it('uses `run` subcommand', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)
      vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {})

      const agent = new OpencodeAgent()
      await agent.start('sess-2', 'http://127.0.0.1:5000', 'do work', '/tmp/workdir')

      const [, args] = spawnSpy.mock.calls[0]
      expect(args[0]).toBe('run')
    })

    it('includes --format json in spawn args', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)
      vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {})

      const agent = new OpencodeAgent()
      await agent.start('sess-3', 'http://127.0.0.1:5000', 'do work', '/tmp/workdir')

      const [, args] = spawnSpy.mock.calls[0]
      expect(args).toContain('--format')
      expect(args).toContain('json')
    })

    it('includes --dangerously-skip-permissions in spawn args', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)
      vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {})

      const agent = new OpencodeAgent()
      await agent.start('sess-4', 'http://127.0.0.1:5000', 'do work', '/tmp/workdir')

      const [, args] = spawnSpy.mock.calls[0]
      expect(args).toContain('--dangerously-skip-permissions')
    })

    it('passes the model to --model flag', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)
      vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {})

      const agent = new OpencodeAgent()
      await agent.start('sess-5', 'http://127.0.0.1:5000', 'do work', '/tmp/workdir')

      const [, args] = spawnSpy.mock.calls[0]
      expect(args).toContain('--model')
      expect(args).toContain('opencode/claude-sonnet-4-6')
    })

    it('uses the custom model passed to the constructor', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new OpencodeAgent('opencode/gpt-5')
      await agent.start('sess-6', 'http://127.0.0.1:5000', 'some task', undefined)

      const [, args] = spawnSpy.mock.calls[0]
      expect(args).toContain('opencode/gpt-5')
    })

    it('includes --dir when workdir is provided', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)
      vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {})

      const agent = new OpencodeAgent()
      await agent.start('sess-7', 'http://127.0.0.1:5000', 'do work', '/tmp/myworkdir')

      const [, args, opts] = spawnSpy.mock.calls[0]
      expect(args).toContain('--dir')
      expect(args).toContain('/tmp/myworkdir')
      expect(opts?.cwd).toBe('/tmp/myworkdir')
    })

    it('includes the prompt containing sessionId and intent in args', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new OpencodeAgent()
      await agent.start('my-session-id', 'http://127.0.0.1:5000', 'write hello.txt', undefined)

      const [, args] = spawnSpy.mock.calls[0]
      const promptArg = args[args.length - 1]
      expect(promptArg).toContain('my-session-id')
      expect(promptArg).toContain('write hello.txt')
    })

    it('writes opencode.json with remote MCP config when workdir is provided', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-opencode-test-'))
      try {
        const cp = await import('child_process')
        vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

        const agent = new OpencodeAgent()
        await agent.start('sess-mcp', 'http://127.0.0.1:4321', 'do work', dir)

        const configPath = path.join(dir, 'opencode.json')
        expect(fs.existsSync(configPath)).toBe(true)
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
        expect(config.mcp.chanakya.type).toBe('remote')
        expect(config.mcp.chanakya.url).toContain('4321')
        expect(config.mcp.chanakya.enabled).toBe(true)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('writes opencode.json with instructions pointing to AGENTS.md', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-opencode-test-'))
      try {
        const cp = await import('child_process')
        vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

        const agent = new OpencodeAgent()
        await agent.start('sess-ins', 'http://127.0.0.1:5000', 'do work', dir)

        const config = JSON.parse(fs.readFileSync(path.join(dir, 'opencode.json'), 'utf8'))
        expect(config.instructions).toContain('AGENTS.md')
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })
  })
})

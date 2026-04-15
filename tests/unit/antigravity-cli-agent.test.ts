import { describe, it, expect, vi, afterEach } from 'vitest'
import { execSync } from 'child_process'
import { AntigravityCliAgent } from '../../src/agents/antigravity-cli-agent'

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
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
    it('returns true when `ag --version` output contains "antigravity"', async () => {
      const cp = await import('child_process')
      vi.spyOn(cp, 'execSync').mockImplementation((_cmd: unknown) => Buffer.from('antigravity version 1.2.3'))

      const agent = new AntigravityCliAgent()
      const result = await agent.available()
      expect(result).toBe(true)
    })

    it('returns true when `ag --version` output contains "antigravity" alongside version info', async () => {
      const cp = await import('child_process')
      vi.spyOn(cp, 'execSync').mockImplementation((_cmd: unknown) => Buffer.from('antigravity-cli v0.9.0'))

      const agent = new AntigravityCliAgent()
      const result = await agent.available()
      expect(result).toBe(true)
    })

    it('returns false when `ag --version` throws (e.g. ag not installed)', async () => {
      const cp = await import('child_process')
      vi.spyOn(cp, 'execSync').mockImplementation((_cmd: unknown) => {
        throw new Error('command not found: ag')
      })

      const agent = new AntigravityCliAgent()
      const result = await agent.available()
      expect(result).toBe(false)
    })

    it('returns false when `ag --version` output is from the_silver_searcher (no "antigravity")', async () => {
      const cp = await import('child_process')
      vi.spyOn(cp, 'execSync').mockImplementation((_cmd: unknown) => Buffer.from('ag version 2.2.0'))

      const agent = new AntigravityCliAgent()
      const result = await agent.available()
      expect(result).toBe(false)
    })
  })

  describe('bootstrap()', () => {
    it('is a no-op — resolves without writing any files', async () => {
      const agent = new AntigravityCliAgent()
      // Should resolve without throwing
      await expect(agent.bootstrap('/tmp/fake-sandbox')).resolves.toBeUndefined()
    })
  })

  describe('isOneShot()', () => {
    it('returns true — ag chat prints and exits without calling task_complete', () => {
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

    it('spawns `ag chat` with the correct arguments', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new AntigravityCliAgent()
      await agent.start('session-123', 'http://localhost:4000', 'write hello.txt', '/tmp/workdir')

      expect(spawnSpy).toHaveBeenCalledOnce()
      const [cmd, args, opts] = spawnSpy.mock.calls[0]
      expect(cmd).toBe('ag')
      expect(args).toEqual(
        expect.arrayContaining(['chat', '-m', 'antigravity-claude-sonnet-4-6', '-s', expect.stringContaining('session-123')])
      )
      expect(args).toEqual(expect.arrayContaining([expect.stringContaining('write hello.txt')]))
      expect(opts?.cwd).toBe('/tmp/workdir')
    })

    it('uses the custom model passed to the constructor', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new AntigravityCliAgent('antigravity-gemini-3.1-pro-high')
      await agent.start('sess-456', 'http://localhost:4000', 'some task', undefined)

      const [, args] = spawnSpy.mock.calls[0]
      expect(args).toContain('antigravity-gemini-3.1-pro-high')
    })

    it('does not use mcpUrl (ag CLI has no MCP support)', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new AntigravityCliAgent()
      await agent.start('sess-789', 'http://localhost:9999', 'test task', undefined)

      const [, args] = spawnSpy.mock.calls[0]
      expect(args.join(' ')).not.toContain('9999')
    })
  })
})

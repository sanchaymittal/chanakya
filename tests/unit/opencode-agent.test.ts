import { describe, it, expect, vi, afterEach } from 'vitest'
import { execSync, spawn } from 'child_process'
import { OpencodeAgent } from '../../src/agents/opencode-agent'
import fs from 'fs'
import os from 'os'
import path from 'path'

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  return { ...actual, execSync: vi.fn(), spawn: vi.fn() }
})
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>()
  return { ...actual, writeFileSync: vi.fn(), mkdirSync: vi.fn(), readFileSync: vi.fn() }
})
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>()
  return { ...actual, homedir: vi.fn() }
})
vi.mock('path', async (importOriginal) => {
  const actual = await importOriginal<typeof import('path')>()
  return { ...actual, join: vi.fn() }
})


describe('OpencodeAgent', () => {
  const MOCK_HOMEDIR = '/home/user'
  const MOCK_SANDBOX_ROOT = '/tmp/sandbox'
  const MOCK_MCP_URL = 'http://localhost:4000'
  const MOCK_SESSION_ID = 'session-123'
  const MOCK_INTENT = 'test task'
  const MOCK_WORKDIR = '/tmp/workdir'

  beforeEach(() => {
    vi.mocked(os.homedir).mockReturnValue(MOCK_HOMEDIR)
    vi.mocked(path.join).mockImplementation((...args) => args.join('/'))
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
      mcpServers: { mempalace: { httpUrl: 'http://mempalace:8080' } }
    }))
    vi.mocked(execSync).mockReturnValue(Buffer.from('')) // Default for execSync
    vi.mocked(spawn).mockReturnValue({} as ReturnType<typeof spawn>) // Default for spawn
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('constructor', () => {
    it('defaults to opencode-default-model model', () => {
      const agent = new OpencodeAgent()
      expect(agent.name).toBe('opencode')
      expect((agent as any).model).toBe('opencode-default-model')
    })

    it('accepts a custom model', () => {
      const agent = new OpencodeAgent('opencode-custom-model')
      expect(agent.name).toBe('opencode')
      expect((agent as any).model).toBe('opencode-custom-model')
    })
  })

  describe('available()', () => {
    it('returns true when `which opencode` exits cleanly', async () => {
      vi.mocked(execSync).mockReturnValue(Buffer.from('/usr/local/bin/opencode'))
      const agent = new OpencodeAgent()
      const result = await agent.available()
      expect(result).toBe(true)
      expect(execSync).toHaveBeenCalledWith('which opencode', { stdio: 'pipe' })
    })

    it('returns false when `which opencode` throws', async () => {
      vi.mocked(execSync).mockImplementation(() => { throw new Error('command not found') })
      const agent = new OpencodeAgent()
      const result = await agent.available()
      expect(result).toBe(false)
    })
  })

  describe('bootstrap()', () => {
    it('writes GEMINI.md and checks mempalace config', async () => {
      const agent = new OpencodeAgent()
      await agent.bootstrap(MOCK_SANDBOX_ROOT)

      expect(fs.readFileSync).toHaveBeenCalledWith(
        `${MOCK_HOMEDIR}/.gemini/settings.json`, 'utf8'
      )
      expect(fs.writeFileSync).toHaveBeenCalledWith(
        `${MOCK_SANDBOX_ROOT}/GEMINI.md`, expect.any(String)
      )
      expect(fs.mkdirSync).not.toHaveBeenCalled() // Should not create dir for bootstrap
    })

    it('throws error if mempalace MCP not configured', async () => {
      vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({})) // No mempalace config
      const agent = new OpencodeAgent()
      await expect(agent.bootstrap(MOCK_SANDBOX_ROOT)).rejects.toThrow(
        'mempalace MCP not configured in ~/.gemini/settings.json — cannot bootstrap agent'
      )
    })
  })

  describe('start()', () => {
    it('spawns `opencode` with the correct arguments and environment in workdir', async () => {
      const agent = new OpencodeAgent()
      await agent.start(MOCK_SESSION_ID, MOCK_MCP_URL, MOCK_INTENT, MOCK_WORKDIR)

      expect(fs.mkdirSync).toHaveBeenCalledWith(`${MOCK_WORKDIR}/.gemini`, { recursive: true })
      expect(fs.writeFileSync).toHaveBeenCalledWith(
        `${MOCK_WORKDIR}/.gemini/settings.json`, expect.any(String)
      )
      expect(spawn).toHaveBeenCalledWith(
        'opencode',
        ['-m', 'opencode-default-model', '-p', expect.stringContaining(MOCK_INTENT), '--yolo'],
        {
          cwd: MOCK_WORKDIR,
          stdio: expect.any(Array),
          env: expect.any(Object),
        }
      )
    })

    it('spawns `opencode` with the default model if none specified in constructor', async () => {
      const agent = new OpencodeAgent()
      await agent.start(MOCK_SESSION_ID, MOCK_MCP_URL, MOCK_INTENT, MOCK_WORKDIR)

      const [, args] = vi.mocked(spawn).mock.calls[0]
      expect(args).toContain('opencode-default-model')
    })

    it('spawns `opencode` with the custom model passed to the constructor', async () => {
      const customModel = 'opencode-best-model'
      const agent = new OpencodeAgent(customModel)
      await agent.start(MOCK_SESSION_ID, MOCK_MCP_URL, MOCK_INTENT, MOCK_WORKDIR)

      const [, args] = vi.mocked(spawn).mock.calls[0]
      expect(args).toContain(customModel)
    })

    it('writes correct mcpServers config to .gemini/settings.json', async () => {
      const agent = new OpencodeAgent()
      await agent.start(MOCK_SESSION_ID, MOCK_MCP_URL, MOCK_INTENT, MOCK_WORKDIR)

      const settingsJson = vi.mocked(fs.writeFileSync).mock.calls[1][1] as string
      const settings = JSON.parse(settingsJson)
      expect(settings.mcpServers.chanakya).toEqual({
        httpUrl: `${MOCK_MCP_URL}/mcp`,
        trust: true,
      })
    })

    it('merges global settings into workdir settings.json', async () => {
      vi.mocked(fs.readFileSync).mockImplementation((p: fs.PathOrFileDescriptor) => {
        if (p === `${MOCK_HOMEDIR}/.gemini/settings.json`) {
          return JSON.stringify({ existingGlobalSetting: 'value', mcpServers: { other: {} } })
        }
        return JSON.stringify({})
      })

      const agent = new OpencodeAgent()
      await agent.start(MOCK_SESSION_ID, MOCK_MCP_URL, MOCK_INTENT, MOCK_WORKDIR)

      const settingsJson = vi.mocked(fs.writeFileSync).mock.calls[1][1] as string
      const settings = JSON.parse(settingsJson)
      expect(settings.existingGlobalSetting).toBe('value')
      expect(settings.mcpServers.chanakya).toBeDefined()
      expect(settings.mcpServers.other).toBeDefined()
    })
  })
})

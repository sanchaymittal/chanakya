import { describe, it, afterEach } from 'vitest'
import { ClaudeAgent } from '../../src/agents/claude-agent'
import { testAgentSpawnAndWrite } from './agent-spawn-helper'

// ─── Test: Claude agent spawns and uses tools ──────────────────────────────
// Requires claude CLI + network (npx mcp-remote download on first run).
// Run explicitly: vitest run tests/integration/spawn-claude.test.ts
// Excluded from default suite via vitest.config.ts to avoid timeout flakiness.

describe('Claude agent spawns and writes a file', () => {
  let cleanup: () => Promise<void> = async () => {} // Initialize with a no-op function

  afterEach(async () => {
    await cleanup()
  })

  it('run completes with a non-empty diff', async () => {
    cleanup = await testAgentSpawnAndWrite(ClaudeAgent, 'claude-code', 180_000)
  }, 180_000)
})

describe('ClaudeAgent.bootstrap()', () => {
  it('writes CLAUDE.md to sandboxRoot', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-test-'))
    try {
      vi.spyOn(fs, 'readFileSync').mockImplementation((p) => {
        if (String(p).includes('.gemini/settings.json')) {
          return JSON.stringify({ mcpServers: { mempalace: { httpUrl: 'http://localhost:9000' } } })
        }
        throw new Error('ENOENT')
      })
      const agent = new ClaudeAgent()
      await agent.bootstrap(dir)
      const content = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8')
      expect(content).toContain('@./skills/chanakya-harness/SKILL.md')
    } finally {
      fs.rmSync(dir, { recursive: true })
      vi.restoreAllMocks()
    }
  })

  it('throws if mempalace not configured', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-test-'))
    try {
      vi.spyOn(fs, 'readFileSync').mockReturnValue(JSON.stringify({ mcpServers: {} }))
      const agent = new ClaudeAgent()
      await expect(agent.bootstrap(dir)).rejects.toThrow(/mempalace MCP not configured/)
    } finally {
      fs.rmSync(dir, { recursive: true })
      vi.restoreAllMocks()
    }
  })

  it('start() includes mempalace in --mcp-config after bootstrap', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-test-'))
    try {
      const mempalaceEntry = { httpUrl: 'http://localhost:9000' }
      vi.spyOn(fs, 'readFileSync').mockReturnValue(
        JSON.stringify({ mcpServers: { mempalace: mempalaceEntry } })
      )
      vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {})
      const spawnMock = vi.fn().mockReturnValue({ stderr: null, on: vi.fn() })
      vi.doMock('child_process', () => ({ spawn: spawnMock, execSync: vi.fn() }))

      const agent = new ClaudeAgent()
      await agent.bootstrap(dir)
      await agent.start('sid', 'http://localhost:1234', 'do work', dir)

      const mcpConfigArg = spawnMock.mock.calls[0][1].find(
        (a: string, i: number, arr: string[]) => arr[i - 1] === '--mcp-config'
      )
      const mcpConfig = JSON.parse(mcpConfigArg) as { mcpServers: Record<string, unknown> }
      expect(mcpConfig.mcpServers['mempalace']).toBeDefined()
      expect(mcpConfig.mcpServers['chanakya']).toBeDefined()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
      vi.restoreAllMocks()
    }
  })
})


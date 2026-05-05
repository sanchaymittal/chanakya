import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { installHarness } from '../../src/cli/commands/install'

describe('chanakya install', () => {
  let homeDir: string
  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), 'chanakya-install-'))
  })
  afterEach(() => {
    rmSync(homeDir, { recursive: true, force: true })
  })

  it('creates ~/.claude.json with chanakya MCP server when absent', async () => {
    await installHarness({ harness: 'claude-code', homeDir, chanakyaDist: '/path/to/dist/cli/index.js' })
    const file = join(homeDir, '.claude.json')
    expect(existsSync(file)).toBe(true)
    const cfg = JSON.parse(readFileSync(file, 'utf8'))
    expect(cfg.mcpServers.chanakya.command).toBe('node')
    expect(cfg.mcpServers.chanakya.args).toEqual(['/path/to/dist/cli/index.js', 'serve', '--stdio'])
  })

  it('updates existing ~/.claude.json without clobbering other servers', async () => {
    const file = join(homeDir, '.claude.json')
    writeFileSync(file, JSON.stringify({
      foo: 'bar',
      mcpServers: { other: { command: 'node', args: ['x'] } },
    }))
    await installHarness({ harness: 'claude-code', homeDir, chanakyaDist: '/path/to/dist/cli/index.js' })
    const cfg = JSON.parse(readFileSync(file, 'utf8'))
    expect(cfg.foo).toBe('bar')
    expect(cfg.mcpServers.other.command).toBe('node')
    expect(cfg.mcpServers.chanakya.command).toBe('node')
  })

  it('is idempotent: running twice produces the same result', async () => {
    await installHarness({ harness: 'claude-code', homeDir, chanakyaDist: '/p1' })
    await installHarness({ harness: 'claude-code', homeDir, chanakyaDist: '/p1' })
    const cfg = JSON.parse(readFileSync(join(homeDir, '.claude.json'), 'utf8'))
    expect(cfg.mcpServers.chanakya.args[0]).toBe('/p1')
  })

  it('overwrites existing chanakya entry when chanakyaDist differs', async () => {
    await installHarness({ harness: 'claude-code', homeDir, chanakyaDist: '/old' })
    await installHarness({ harness: 'claude-code', homeDir, chanakyaDist: '/new' })
    const cfg = JSON.parse(readFileSync(join(homeDir, '.claude.json'), 'utf8'))
    expect(cfg.mcpServers.chanakya.args[0]).toBe('/new')
  })

  it('rejects unknown harness', async () => {
    await expect(installHarness({ harness: 'unknown' as never, homeDir, chanakyaDist: '/p' })).rejects.toThrow(/unsupported harness/)
  })

  it('throws if existing ~/.claude.json is not valid JSON', async () => {
    const file = join(homeDir, '.claude.json')
    writeFileSync(file, '{not valid json}')
    await expect(installHarness({ harness: 'claude-code', homeDir, chanakyaDist: '/p' })).rejects.toThrow(/not valid JSON/)
  })
})

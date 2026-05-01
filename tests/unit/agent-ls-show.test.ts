import { describe, it, expect, vi, beforeEach } from 'vitest'
import { agentCommand } from '../../src/cli/commands/agent'
import * as registry from '../../src/agents/registry'
import * as quota from '../../src/agents/quota'

vi.mock('../../src/agents/registry')
vi.mock('../../src/agents/quota')
vi.mock('child_process', () => ({
  execSync: vi.fn()
}))

const mockRegistry = {
  agents: [
    { name: 'gemini', cli: 'gemini', quotaCheckCmd: 'check', checkAvailable: 'which gemini' },
    { name: 'claude-code', cli: 'claude', quotaCheckCmd: null, checkAvailable: 'which claude' },
    { name: 'antigravity', cli: 'ag', quotaCheckCmd: null, checkAvailable: 'ag chat --help' },
    { name: 'opencode', cli: 'opencode', quotaCheckCmd: null, checkAvailable: 'which opencode' }
  ]
}

const mockQuota = {
  gemini: { exhausted: false, checkedAt: '...', resetAt: '...' }
}

describe('agent ls/show CLI', () => {
  let consoleSpy: ReturnType<typeof vi.spyOn>
  let consoleErrSpy: ReturnType<typeof vi.spyOn>
  let exitSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.resetAllMocks()
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(((c?: number) => {
      throw new Error(`exit ${c}`)
    }) as never)
    
    vi.mocked(registry.loadRegistry).mockResolvedValue(mockRegistry as any)
    vi.mocked(quota.loadQuotaCache).mockResolvedValue(mockQuota as any)
  })

  it('ls output contains all four agent names', async () => {
    const cmd = agentCommand()
    await cmd.parseAsync(['node', 'agent', 'ls'])
    
    const output = consoleSpy.mock.calls.map(args => args.join(' ')).join('\n')
    expect(output).toContain('gemini')
    expect(output).toContain('claude-code')
    expect(output).toContain('antigravity')
    expect(output).toContain('opencode')
  })

  it('show gemini contains defaultModel and gemini default', async () => {
    const cmd = agentCommand()
    await cmd.parseAsync(['node', 'agent', 'show', 'gemini'])
    
    const output = consoleSpy.mock.calls.map(args => args.join(' ')).join('\n')
    expect(output).toContain('Agent: gemini')
    expect(output).toContain('defaultModel:   gemini-3.1-flash-lite-preview')
  })

  it('show unknown-x exits code 1 with stderr error', async () => {
    const cmd = agentCommand()
    await expect(cmd.parseAsync(['node', 'agent', 'show', 'unknown-x'])).rejects.toThrow('exit 1')
    
    expect(consoleErrSpy).toHaveBeenCalledWith(expect.stringContaining('Unknown agent "unknown-x"'))
    expect(exitSpy).toHaveBeenCalledWith(1)
  })

  it('show for agent with checkQuota null prints n/a', async () => {
    const cmd = agentCommand()
    await cmd.parseAsync(['node', 'agent', 'show', 'claude-code'])
    
    const output = consoleSpy.mock.calls.map(args => args.join(' ')).join('\n')
    expect(output).toContain('checkQuota:     n/a')
  })

  it('effortMap[antigravity-claude-opus-4-6-thinking] returns max', async () => {
    const { loadRegistry } = await vi.importActual<typeof import('../../src/agents/registry')>('../../src/agents/registry')
    const reg = await loadRegistry()
    const ag = reg.agents.find(a => a.name === 'antigravity')
    const opus = ag?.models.find(m => m.id === 'antigravity-claude-opus-4-6-thinking')
    expect(opus?.effort).toBe('max')
  })
})

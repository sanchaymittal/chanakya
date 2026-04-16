import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as fs from 'fs/promises'
import * as childProcess from 'child_process'

vi.mock('fs/promises')
vi.mock('child_process')
vi.mock('../../src/agents/registry')
vi.mock('../../src/agents/quota')

import { loadRegistry } from '../../src/agents/registry'
import { loadQuotaCache, probeQuota, saveQuotaCache } from '../../src/agents/quota'

const mockAgentWithQuota = {
  name: 'gemini',
  cli: 'gemini',
  checkAvailable: 'which gemini',
  quotaCheckCmd: "gemini -p 'hi' 2>&1",
  quotaErrorPattern: 'quota|TerminalQuotaError',
  quotaCheckTTLHours: 6,
  models: [{ id: 'gemini-3.1-flash-lite-preview', effort: 'low', intents: ['coding'] }],
}

const mockAgentNoQuota = {
  name: 'claude-code',
  cli: 'claude',
  checkAvailable: 'which claude',
  quotaCheckCmd: null,
  models: [{ id: 'claude-sonnet-4-6', effort: 'medium', intents: ['coding'] }],
}

const mockRegistry = {
  agents: [mockAgentWithQuota, mockAgentNoQuota],
}

describe('agentCommand probe', () => {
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
  })

  it('probe known agent with quotaCheckCmd — writes cache and prints available result', async () => {
    vi.mocked(loadRegistry).mockResolvedValue(mockRegistry as any)
    vi.mocked(probeQuota).mockResolvedValue(false) // not exhausted
    vi.mocked(loadQuotaCache).mockResolvedValue({})
    vi.mocked(saveQuotaCache).mockResolvedValue(undefined)

    const { agentCommand } = await import('../../src/cli/commands/agent')
    const cmd = agentCommand()
    await cmd.parseAsync(['node', 'agent', 'probe', 'gemini'])

    expect(probeQuota).toHaveBeenCalledWith(mockAgentWithQuota)
    expect(saveQuotaCache).toHaveBeenCalledWith(
      expect.objectContaining({
        gemini: expect.objectContaining({
          exhausted: false,
          checkedAt: expect.any(String),
          resetAt: expect.any(String),
        }),
      })
    )
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('available'))
  })

  it('probe known agent with quotaCheckCmd — shows exhausted when quota is exhausted', async () => {
    vi.mocked(loadRegistry).mockResolvedValue(mockRegistry as any)
    vi.mocked(probeQuota).mockResolvedValue(true) // exhausted
    vi.mocked(loadQuotaCache).mockResolvedValue({})
    vi.mocked(saveQuotaCache).mockResolvedValue(undefined)

    const { agentCommand } = await import('../../src/cli/commands/agent')
    const cmd = agentCommand()
    await cmd.parseAsync(['node', 'agent', 'probe', 'gemini'])

    expect(saveQuotaCache).toHaveBeenCalledWith(
      expect.objectContaining({
        gemini: expect.objectContaining({ exhausted: true }),
      })
    )
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('exhausted'))
  })

  it('probe agent with quotaCheckCmd null — prints no-quota message and skips cache write', async () => {
    vi.mocked(loadRegistry).mockResolvedValue(mockRegistry as any)

    const { agentCommand } = await import('../../src/cli/commands/agent')
    const cmd = agentCommand()
    await cmd.parseAsync(['node', 'agent', 'probe', 'claude-code'])

    expect(probeQuota).not.toHaveBeenCalled()
    expect(saveQuotaCache).not.toHaveBeenCalled()
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('no quota check'))
  })

  it('probe unknown agent name — exits with 1 and lists registered agents', async () => {
    vi.mocked(loadRegistry).mockResolvedValue(mockRegistry as any)

    const { agentCommand } = await import('../../src/cli/commands/agent')
    const cmd = agentCommand()

    await expect(
      cmd.parseAsync(['node', 'agent', 'probe', 'nonexistent'])
    ).rejects.toThrow('exit 1')

    expect(consoleErrSpy).toHaveBeenCalledWith(
      expect.stringContaining('nonexistent')
    )
    expect(consoleErrSpy).toHaveBeenCalledWith(
      expect.stringContaining('gemini')
    )
  })

  it('cache merges with existing entries — preserves old entries while adding new one', async () => {
    const existingCache = {
      'claude-code': { exhausted: false, checkedAt: '2026-04-17T01:00:00Z', resetAt: '2026-04-17T07:00:00Z' },
    }
    vi.mocked(loadRegistry).mockResolvedValue(mockRegistry as any)
    vi.mocked(probeQuota).mockResolvedValue(false)
    vi.mocked(loadQuotaCache).mockResolvedValue(existingCache as any)
    vi.mocked(saveQuotaCache).mockResolvedValue(undefined)

    const { agentCommand } = await import('../../src/cli/commands/agent')
    const cmd = agentCommand()
    await cmd.parseAsync(['node', 'agent', 'probe', 'gemini'])

    expect(saveQuotaCache).toHaveBeenCalledWith(
      expect.objectContaining({
        'claude-code': existingCache['claude-code'],
        gemini: expect.objectContaining({ exhausted: false }),
      })
    )
  })
})

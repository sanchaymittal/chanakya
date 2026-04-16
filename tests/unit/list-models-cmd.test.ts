import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Mock listModels from the agents/list module
vi.mock('../../src/agents/list', () => ({
  listModels: vi.fn(),
}))

import { listModels } from '../../src/agents/list'
import type { ListedModel } from '../../src/agents/list'

const mockResults: ListedModel[] = [
  {
    agent: 'gemini',
    model: 'gemini-3-flash-preview',
    effort: 'medium',
    intents: ['coding', 'reviewing'],
    available: true,
    quotaOk: true,
    effortDistance: 0,
  },
  {
    agent: 'claude-code',
    model: 'claude-sonnet-4-6',
    effort: 'medium',
    intents: ['coding', 'reviewing', 'text'],
    available: true,
    quotaOk: false,
    effortDistance: 0,
  },
]

describe('listModelsCommand', () => {
  let consoleLogSpy: ReturnType<typeof vi.spyOn>
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>
  let processExitSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    processExitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation(((code?: number) => {
        throw new Error(`exit ${code}`)
      }) as any)
    vi.mocked(listModels).mockResolvedValue(mockResults)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('calls listModels with intent and effort from opts', async () => {
    const { listModelsCommand } = await import('../../src/cli/commands/list-models')
    await listModelsCommand({ intent: 'coding', effort: 'medium', json: false })
    expect(listModels).toHaveBeenCalledWith({ intent: 'coding', effort: 'medium' })
  })

  it('calls listModels with no filters when opts are empty', async () => {
    const { listModelsCommand } = await import('../../src/cli/commands/list-models')
    await listModelsCommand({ json: false })
    expect(listModels).toHaveBeenCalledWith({ intent: undefined, effort: undefined })
  })

  it('outputs JSON when --json flag is set', async () => {
    const { listModelsCommand } = await import('../../src/cli/commands/list-models')
    await listModelsCommand({ intent: 'coding', effort: 'medium', json: true })
    expect(consoleLogSpy).toHaveBeenCalledWith(JSON.stringify(mockResults, null, 2))
  })

  it('outputs table with agent and model names in default mode', async () => {
    const { listModelsCommand } = await import('../../src/cli/commands/list-models')
    await listModelsCommand({ json: false })
    const allOutput = consoleLogSpy.mock.calls.map((c) => c.join(' ')).join('\n')
    expect(allOutput).toContain('gemini')
    expect(allOutput).toContain('gemini-3-flash-preview')
    expect(allOutput).toContain('claude-code')
    expect(allOutput).toContain('claude-sonnet-4-6')
  })

  it('exits with code 1 and error message for invalid intent', async () => {
    const { listModelsCommand } = await import('../../src/cli/commands/list-models')
    await expect(
      listModelsCommand({ intent: 'invalid-intent', json: false })
    ).rejects.toThrow('exit 1')
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Invalid intent')
    )
  })

  it('exits with code 1 and error message for invalid effort', async () => {
    const { listModelsCommand } = await import('../../src/cli/commands/list-models')
    await expect(
      listModelsCommand({ effort: 'extreme', json: false })
    ).rejects.toThrow('exit 1')
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Invalid effort')
    )
  })

  it('shows "No models match" message when results are empty', async () => {
    vi.mocked(listModels).mockResolvedValue([])
    const { listModelsCommand } = await import('../../src/cli/commands/list-models')
    await listModelsCommand({ json: false })
    const allOutput = consoleLogSpy.mock.calls.map((c) => c.join(' ')).join('\n')
    expect(allOutput).toContain('No models match')
  })
})

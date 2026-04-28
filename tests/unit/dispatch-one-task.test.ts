import { describe, it, expect, vi } from 'vitest'
import { dispatchOneTask } from '../../src/core/dispatch-one-task'

const makeAgent = (name = 'gemini') => ({ name, available: vi.fn().mockResolvedValue(true) })
const makeSelectAgent = (agentName = 'gemini') =>
  vi.fn().mockResolvedValue(makeAgent(agentName))

describe('dispatchOneTask — single-attempt happy path', () => {
  it('returns success + diff + summary on harness success', async () => {
    const harness = { run: vi.fn().mockResolvedValue({ status: 'success', summary: 'ok', artifacts: [] }) }
    const sandboxFactory = vi.fn().mockResolvedValue({
      commitAll: vi.fn().mockResolvedValue(undefined),
      diffSinceBase: vi.fn().mockResolvedValue('--- a/foo\n+++ b/foo\n'),
      push: vi.fn().mockResolvedValue(undefined),
      createPR: vi.fn().mockResolvedValue('https://pr-url'),
      remove: vi.fn().mockResolvedValue(undefined),
      root: '/tmp/sandbox',
      branch: 'feat/x',
    })
    const result = await dispatchOneTask({
      runId: 'r1', taskId: 't1', name: 'task', intent: 'do thing',
      agentType: 'gemini', baseBranch: 'main',
      _harness: harness as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: makeSelectAgent() as any,
    })
    expect(result.status).toBe('success')
    expect(result.diff).toContain('+++ b/foo')
    expect(result.prUrl).toBe('https://pr-url')
    // Single attempt — decisionChain has exactly one entry
    expect(result.decisionChain).toHaveLength(1)
    expect(result.decisionChain![0].agent).toBe('gemini')
    // harness.run called exactly once — no extra retries
    expect(harness.run).toHaveBeenCalledTimes(1)
  })

  it('returns failure on harness failure, removes sandbox', async () => {
    const harness = { run: vi.fn().mockResolvedValue({ status: 'failure', summary: 'boom', artifacts: [] }) }
    const remove = vi.fn().mockResolvedValue(undefined)
    const sandboxFactory = vi.fn().mockResolvedValue({
      commitAll: vi.fn(), diffSinceBase: vi.fn().mockResolvedValue(''),
      push: vi.fn(), createPR: vi.fn(), remove, root: '/tmp/sandbox', branch: 'feat/x',
    })
    const result = await dispatchOneTask({
      runId: 'r1', taskId: 't1', name: 'task', intent: 'do thing',
      agentType: 'gemini', baseBranch: 'main',
      _harness: harness as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: makeSelectAgent() as any,
    })
    expect(result.status).toBe('failure')
    expect(remove).toHaveBeenCalled()
  })
})

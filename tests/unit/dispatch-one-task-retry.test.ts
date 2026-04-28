import { describe, it, expect, vi } from 'vitest'
import { dispatchOneTask } from '../../src/core/dispatch-one-task'

// ---- helpers ---------------------------------------------------------------

function makeSandbox(overrides: Partial<{
  commitAll: any; diffSinceBase: any; push: any; createPR: any; remove: any
}> = {}) {
  return {
    commitAll: vi.fn().mockResolvedValue(undefined),
    diffSinceBase: vi.fn().mockResolvedValue('--- a/f\n+++ b/f\n@@ -1 +1 @@\n-old\n+new\n'),
    push: vi.fn().mockResolvedValue(undefined),
    createPR: vi.fn().mockResolvedValue('https://pr-url'),
    remove: vi.fn().mockResolvedValue(undefined),
    root: '/tmp/sandbox',
    branch: 'feat/x',
    ...overrides,
  }
}

function makeAgent(name: string) {
  return { name, available: vi.fn().mockResolvedValue(true) }
}

// ---- tests -----------------------------------------------------------------

describe('dispatchOneTask — retry/fallback ladder', () => {
  it('succeeds on second attempt after first fails; decisionChain has 2 entries', async () => {
    const agent1 = makeAgent('gemini')
    const agent2 = makeAgent('claude-code')

    // selectAgent returns gemini on attempt 1, claude-code on attempt 2
    const selectAgentMock = vi.fn()
      .mockResolvedValueOnce(agent1)
      .mockResolvedValueOnce(agent2)

    // harness.run fails for gemini, succeeds for claude-code
    const harness = {
      run: vi.fn()
        .mockResolvedValueOnce({ status: 'failure', summary: 'gemini quota exhausted', artifacts: [] })
        .mockResolvedValueOnce({ status: 'success', summary: 'done on claude', artifacts: [] }),
    }

    // sandboxFactory returns a fresh sandbox each time
    const sb1 = makeSandbox()
    const sb2 = makeSandbox()
    const sandboxFactory = vi.fn()
      .mockResolvedValueOnce(sb1)
      .mockResolvedValueOnce(sb2)

    const result = await dispatchOneTask({
      runId: 'r1', taskId: 't1', name: 'task', intent: 'do thing',
      agentType: 'auto', baseBranch: 'main',
      _harness: harness as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: selectAgentMock as any,
    })

    expect(result.status).toBe('success')
    expect(result.summary).toBe('done on claude')
    expect(result.prUrl).toBe('https://pr-url')

    // Two entries in the chain
    expect(result.decisionChain).toHaveLength(2)
    expect(result.decisionChain![0].agent).toBe('gemini')
    expect(result.decisionChain![1].agent).toBe('claude-code')
    expect(result.decisionChain![0].reason).toContain('attempt 1')
    expect(result.decisionChain![1].reason).toContain('attempt 2')

    // First sandbox was cleaned up after failure
    expect(sb1.remove).toHaveBeenCalled()
    // Second sandbox committed and pushed
    expect(sb2.commitAll).toHaveBeenCalled()
    expect(sb2.push).toHaveBeenCalled()
  })

  it('returns failure with 3-entry decisionChain when all attempts fail', async () => {
    const agents = [makeAgent('gemini'), makeAgent('claude-code'), makeAgent('antigravity')]
    const selectAgentMock = vi.fn()
      .mockResolvedValueOnce(agents[0])
      .mockResolvedValueOnce(agents[1])
      .mockResolvedValueOnce(agents[2])

    const harness = {
      run: vi.fn()
        .mockResolvedValueOnce({ status: 'failure', summary: 'gemini failed', artifacts: [] })
        .mockResolvedValueOnce({ status: 'failure', summary: 'claude failed', artifacts: [] })
        .mockResolvedValueOnce({ status: 'failure', summary: 'antigravity failed', artifacts: [] }),
    }

    const sandboxes = [makeSandbox(), makeSandbox(), makeSandbox()]
    const sandboxFactory = vi.fn()
      .mockResolvedValueOnce(sandboxes[0])
      .mockResolvedValueOnce(sandboxes[1])
      .mockResolvedValueOnce(sandboxes[2])

    const result = await dispatchOneTask({
      runId: 'r1', taskId: 't2', name: 'task', intent: 'do thing',
      agentType: 'auto', baseBranch: 'main',
      _harness: harness as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: selectAgentMock as any,
    })

    expect(result.status).toBe('failure')
    expect(result.decisionChain).toHaveLength(3)
    expect(result.decisionChain![0].agent).toBe('gemini')
    expect(result.decisionChain![1].agent).toBe('claude-code')
    expect(result.decisionChain![2].agent).toBe('antigravity')

    // All sandboxes removed
    for (const sb of sandboxes) {
      expect(sb.remove).toHaveBeenCalled()
    }

    // Final error is the last failure summary
    expect(result.error).toBe('antigravity failed')
  })

  it('accumulates excludeAgents across attempts', async () => {
    const agent1 = makeAgent('gemini')
    const agent2 = makeAgent('claude-code')

    const selectAgentMock = vi.fn()
      .mockResolvedValueOnce(agent1)
      .mockResolvedValueOnce(agent2)

    const harness = {
      run: vi.fn()
        .mockResolvedValueOnce({ status: 'failure', summary: 'failed', artifacts: [] })
        .mockResolvedValueOnce({ status: 'success', summary: 'ok', artifacts: [] }),
    }

    const sb1 = makeSandbox()
    const sb2 = makeSandbox()
    const sandboxFactory = vi.fn()
      .mockResolvedValueOnce(sb1)
      .mockResolvedValueOnce(sb2)

    await dispatchOneTask({
      runId: 'r1', taskId: 't3', name: 'task', intent: 'do thing',
      agentType: 'auto', baseBranch: 'main',
      _harness: harness as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: selectAgentMock as any,
    })

    // First call: excludeAgents is empty
    expect(selectAgentMock).toHaveBeenNthCalledWith(
      1,
      'auto', undefined,
      expect.objectContaining({ excludeAgents: [] }),
    )
    // Second call: excludeAgents contains 'gemini' (the failed agent)
    expect(selectAgentMock).toHaveBeenNthCalledWith(
      2,
      'auto', undefined,
      expect.objectContaining({ excludeAgents: ['gemini'] }),
    )
  })

  it('treats partial output with diff as success on retry', async () => {
    const agent1 = makeAgent('gemini')
    const agent2 = makeAgent('claude-code')

    const selectAgentMock = vi.fn()
      .mockResolvedValueOnce(agent1)
      .mockResolvedValueOnce(agent2)

    const harness = {
      run: vi.fn()
        .mockResolvedValueOnce({ status: 'failure', summary: 'failed', artifacts: [] })
        .mockResolvedValueOnce({ status: 'partial', diff: '--- a\n+++ b\n', summary: 'partial done', artifacts: [] }),
    }

    const sb1 = makeSandbox()
    const sb2 = makeSandbox({ diffSinceBase: vi.fn().mockResolvedValue('--- a\n+++ b\n') })
    const sandboxFactory = vi.fn()
      .mockResolvedValueOnce(sb1)
      .mockResolvedValueOnce(sb2)

    const result = await dispatchOneTask({
      runId: 'r1', taskId: 't4', name: 'task', intent: 'do thing',
      agentType: 'auto', baseBranch: 'main',
      _harness: harness as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: selectAgentMock as any,
    })

    expect(result.status).toBe('success')
    expect(result.decisionChain).toHaveLength(2)
  })

  it('stops and records failure when selectAgent throws on all attempts', async () => {
    const selectAgentMock = vi.fn()
      .mockRejectedValue(new Error('no agents available'))

    const harness = { run: vi.fn() }
    const sb = makeSandbox()
    const sandboxFactory = vi.fn().mockResolvedValue(sb)

    const result = await dispatchOneTask({
      runId: 'r1', taskId: 't5', name: 'task', intent: 'do thing',
      agentType: 'auto', baseBranch: 'main',
      _harness: harness as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: selectAgentMock as any,
    })

    expect(result.status).toBe('failure')
    expect(result.error).toContain('no agents available')
    // harness.run is never called when selectAgent throws
    expect(harness.run).not.toHaveBeenCalled()
    // decisionChain records the unknown-agent failure
    expect(result.decisionChain![0].agent).toBe('(unknown)')
  })
})

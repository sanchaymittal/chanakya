import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import chalk from 'chalk'

vi.mock('../../src/core/dispatch-one-task', () => ({
  dispatchOneTask: vi.fn(),
}))
vi.mock('../../src/runtime/subagent-template-loader', () => ({
  loadSubagentTemplate: vi.fn(),
}))
vi.mock('../../src/memory/sqlite', () => ({
  createRun: vi.fn(),
  getRun: vi.fn(),
  updateRunState: vi.fn(),
}))
vi.mock('../../src/memory/mempalace', () => ({
  emit: vi.fn(),
}))

import { dispatchOneTask } from '../../src/core/dispatch-one-task'
import { loadSubagentTemplate } from '../../src/runtime/subagent-template-loader'
import { createRun, getRun, updateRunState } from '../../src/memory/sqlite'
import { emit } from '../../src/memory/mempalace'

const mockDispatch = vi.mocked(dispatchOneTask)
const mockLoader = vi.mocked(loadSubagentTemplate)
const mockCreateRun = vi.mocked(createRun)
const mockGetRun = vi.mocked(getRun)
const mockUpdateRunState = vi.mocked(updateRunState)
const mockEmit = vi.mocked(emit)

// Default dispatch result
const DEFAULT_RESULT = {
  taskId: 'spawn',
  status: 'success' as const,
  prUrl: 'https://github.com/owner/repo/pull/1',
  diff: '+code',
  summary: 'task completed',
  artifacts: [],
  decisionChain: [{ agent: 'claude-code', model: 'claude-sonnet-4-6', reason: 'sdk-tier' }],
}

let consoleSpy: ReturnType<typeof vi.spyOn>
let consoleErrSpy: ReturnType<typeof vi.spyOn>
let origIsTTY: boolean | undefined

beforeEach(() => {
  vi.clearAllMocks()
  mockDispatch.mockResolvedValue(DEFAULT_RESULT)
  mockLoader.mockResolvedValue(null)
  mockGetRun.mockReturnValue(undefined)  // run row absent → spawn-agent must create it
  consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  origIsTTY = (process.stdout as any).isTTY
  // Default: non-TTY so colors are suppressed
  Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true })
  process.exitCode = undefined
})

afterEach(() => {
  Object.defineProperty(process.stdout, 'isTTY', { value: origIsTTY, configurable: true })
  consoleSpy.mockRestore()
  consoleErrSpy.mockRestore()
  vi.restoreAllMocks()
})

describe('spawnAgentCommand — dispatch defaults', () => {
  it('calls dispatchOneTask with agentType:claude-code, coding, pr when no options given', async () => {
    const { spawnAgentCommand } = await import('../../src/cli/commands/spawn-agent')
    await spawnAgentCommand('coder', 'implement feature X', {})

    expect(mockDispatch).toHaveBeenCalledOnce()
    const call = mockDispatch.mock.calls[0][0]
    expect(call.agentType).toBe('claude-code')
    expect(call.intentCategory).toBe('coding')
    expect(call.publishMode).toBe('pr')
    expect(call.intent).toBe('implement feature X')
    expect(call.taskId).toBe('spawn')
    expect(call.baseBranch).toBe('main')
  })

  it('passes --agent gemini as agentType', async () => {
    const { spawnAgentCommand } = await import('../../src/cli/commands/spawn-agent')
    await spawnAgentCommand('coder', 'intent', { agent: 'gemini' })

    const call = mockDispatch.mock.calls[0][0]
    expect(call.agentType).toBe('gemini')
  })

  it('--type reviewing defaults publishMode to none', async () => {
    const { spawnAgentCommand } = await import('../../src/cli/commands/spawn-agent')
    await spawnAgentCommand('reviewer', 'review PR', { type: 'reviewing' })

    const call = mockDispatch.mock.calls[0][0]
    expect(call.intentCategory).toBe('reviewing')
    expect(call.publishMode).toBe('none')
  })

  it('--type reviewing --publish-mode pr: explicit pr wins', async () => {
    const { spawnAgentCommand } = await import('../../src/cli/commands/spawn-agent')
    await spawnAgentCommand('reviewer', 'review PR', { type: 'reviewing', publishMode: 'pr' })

    const call = mockDispatch.mock.calls[0][0]
    expect(call.publishMode).toBe('pr')
  })
})

describe('spawnAgentCommand — system prompt resolution', () => {
  it('--system raw text: intent contains <<SYSTEM>> block; loader NOT called', async () => {
    const { spawnAgentCommand } = await import('../../src/cli/commands/spawn-agent')
    await spawnAgentCommand('coder', 'do stuff', { system: 'You are a coder.' })

    expect(mockLoader).not.toHaveBeenCalled()
    const call = mockDispatch.mock.calls[0][0]
    expect(call.intent).toBe('<<SYSTEM>>\nYou are a coder.\n<<END>>\n\ndo stuff')
  })

  it('template returned: intent uses template.body; template.model applied when --model not set', async () => {
    mockLoader.mockResolvedValue({
      name: 'coder',
      description: 'a coder',
      model: 'claude-opus-4-custom',
      body: 'You are an expert coder.',
      sourcePath: '/home/user/.claude/agents/coder.md',
    })

    const { spawnAgentCommand } = await import('../../src/cli/commands/spawn-agent')
    await spawnAgentCommand('coder', 'implement X', {})

    const call = mockDispatch.mock.calls[0][0]
    expect(call.intent).toBe('<<SYSTEM>>\nYou are an expert coder.\n<<END>>\n\nimplement X')
    expect(call.model).toBe('claude-opus-4-custom')
  })

  it('--model override takes precedence over template.model', async () => {
    mockLoader.mockResolvedValue({
      name: 'coder',
      model: 'template-model',
      body: 'You are a coder.',
      sourcePath: '/home/user/.claude/agents/coder.md',
    })

    const { spawnAgentCommand } = await import('../../src/cli/commands/spawn-agent')
    await spawnAgentCommand('coder', 'intent', { model: 'explicit-model' })

    const call = mockDispatch.mock.calls[0][0]
    expect(call.model).toBe('explicit-model')
  })

  it('no system and no template: intent is prompt raw, model is undefined', async () => {
    mockLoader.mockResolvedValue(null)

    const { spawnAgentCommand } = await import('../../src/cli/commands/spawn-agent')
    await spawnAgentCommand('anon', 'raw prompt', {})

    const call = mockDispatch.mock.calls[0][0]
    expect(call.intent).toBe('raw prompt')
    expect(call.model).toBeUndefined()
  })
})

describe('spawnAgentCommand — --json output', () => {
  it('--json: stdout single parseable JSON line with all spec-required fields', async () => {
    const { spawnAgentCommand } = await import('../../src/cli/commands/spawn-agent')
    await spawnAgentCommand('coder', 'intent', { json: true })

    const logCalls = consoleSpy.mock.calls.map(c => c.join(' '))
    const jsonLine = logCalls.find(l => {
      try { JSON.parse(l); return true } catch { return false }
    })

    expect(jsonLine).toBeDefined()
    const parsed = JSON.parse(jsonLine!)
    expect(typeof parsed.runId).toBe('string')
    expect(parsed.status).toBe('success')
    expect(parsed.summary).toBe('task completed')
    // Spec-required passthrough fields — guard against silent drops
    expect(parsed.model).toBe('claude-sonnet-4-6')
    expect(parsed.agent).toBe('claude-code')
    expect(parsed.prUrl).toBe('https://github.com/owner/repo/pull/1')
    expect(parsed.decisionChain).toEqual([
      { agent: 'claude-code', model: 'claude-sonnet-4-6', reason: 'sdk-tier' },
    ])
  })
})

describe('spawnAgentCommand — reviewing colorizer', () => {
  it('BLOCKER/NIT/FINDING prefixes (incl. colon) wrapped in ANSI escapes when type=reviewing on TTY', async () => {
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
    const origLevel = chalk.level
    chalk.level = 1 // force ANSI in test (vitest non-TTY auto-disables otherwise)

    mockDispatch.mockResolvedValue({
      ...DEFAULT_RESULT,
      summary: 'BLOCKER: critical issue\nNIT: minor thing\nFINDING: interesting info\n',
    })

    const { spawnAgentCommand } = await import('../../src/cli/commands/spawn-agent')
    await spawnAgentCommand('reviewer', 'review PR', { type: 'reviewing' })

    const allOutput = consoleSpy.mock.calls.flat().join('\n')
    const stripped = allOutput.replace(/\x1b\[[0-9;]*m/g, '')
    expect(stripped).toContain('BLOCKER:')
    expect(stripped).toContain('NIT:')
    expect(stripped).toContain('FINDING:')

    // Anti-tautological: assert the colon is INSIDE the ANSI-wrapped prefix
    // (catches off-by-one slice that leaves the colon uncolored)
    const ansi = '\\x1b\\[[0-9;]*m'
    expect(allOutput).toMatch(new RegExp(`${ansi}BLOCKER:${ansi}`))
    expect(allOutput).toMatch(new RegExp(`${ansi}NIT:${ansi}`))
    expect(allOutput).toMatch(new RegExp(`${ansi}FINDING:${ansi}`))

    chalk.level = origLevel
  })
})

describe('spawnAgentCommand — run row initialization (FK fix)', () => {
  it('calls createRun BEFORE dispatchOneTask when run row absent', async () => {
    mockGetRun.mockReturnValue(undefined)

    const { spawnAgentCommand } = await import('../../src/cli/commands/spawn-agent')
    await spawnAgentCommand('coder', 'intent', {})

    // createRun must be called
    expect(mockCreateRun).toHaveBeenCalledOnce()
    const createCall = mockCreateRun.mock.calls[0]
    expect(typeof createCall[0]).toBe('string')  // runId
    expect(createCall[1]).toBe('intent')          // intent
    expect(createCall[2]).toBe('main')            // baseBranch

    // emit run:created must be called
    expect(mockEmit).toHaveBeenCalledWith(
      expect.any(String),
      'run:created',
      expect.objectContaining({ intent: 'intent' }),
    )

    // Ordering: createRun before dispatchOneTask (catches "fix not applied" regression)
    const createOrder = mockCreateRun.mock.invocationCallOrder[0]
    const dispatchOrder = mockDispatch.mock.invocationCallOrder[0]
    expect(createOrder).toBeLessThan(dispatchOrder)
  })

  it('skips createRun when run row already exists (idempotent)', async () => {
    mockGetRun.mockReturnValue({
      id: 'preexisting',
      state: 'queued',
      intent: 'old',
      base_branch: 'main',
      created_at: '2024-01-01T00:00:00.000Z',
      updated_at: '2024-01-01T00:00:00.000Z',
    } as any)

    const { spawnAgentCommand } = await import('../../src/cli/commands/spawn-agent')
    await spawnAgentCommand('coder', 'intent', {})

    expect(mockCreateRun).not.toHaveBeenCalled()
    expect(mockEmit).not.toHaveBeenCalled()
  })

  it('passes the same runId to createRun and dispatchOneTask', async () => {
    mockGetRun.mockReturnValue(undefined)

    const { spawnAgentCommand } = await import('../../src/cli/commands/spawn-agent')
    await spawnAgentCommand('coder', 'intent', {})

    const createRunId = mockCreateRun.mock.calls[0][0]
    const dispatchRunId = mockDispatch.mock.calls[0][0].runId
    expect(createRunId).toBe(dispatchRunId)
  })

  it('transitions runs.state queued → executing → completed on success', async () => {
    mockGetRun.mockReturnValue(undefined)
    mockDispatch.mockResolvedValue({ ...DEFAULT_RESULT, status: 'success' })

    const { spawnAgentCommand } = await import('../../src/cli/commands/spawn-agent')
    await spawnAgentCommand('coder', 'intent', {})

    expect(mockUpdateRunState).toHaveBeenCalledTimes(2)
    expect(mockUpdateRunState.mock.calls[0][1]).toBe('executing')
    expect(mockUpdateRunState.mock.calls[1][1]).toBe('completed')

    // Ordering: executing before dispatch, completed after
    const execOrder = mockUpdateRunState.mock.invocationCallOrder[0]
    const dispatchOrder = mockDispatch.mock.invocationCallOrder[0]
    const completeOrder = mockUpdateRunState.mock.invocationCallOrder[1]
    expect(execOrder).toBeLessThan(dispatchOrder)
    expect(dispatchOrder).toBeLessThan(completeOrder)
  })

  it('transitions runs.state to failed when dispatchOneTask returns failure', async () => {
    mockGetRun.mockReturnValue(undefined)
    mockDispatch.mockResolvedValue({ ...DEFAULT_RESULT, status: 'failure' })

    const { spawnAgentCommand } = await import('../../src/cli/commands/spawn-agent')
    await spawnAgentCommand('coder', 'intent', {})

    expect(mockUpdateRunState.mock.calls[1][1]).toBe('failed')
  })

  it('transitions runs.state to failed when dispatchOneTask throws', async () => {
    mockGetRun.mockReturnValue(undefined)
    mockDispatch.mockRejectedValue(new Error('boom'))

    const { spawnAgentCommand } = await import('../../src/cli/commands/spawn-agent')
    await spawnAgentCommand('coder', 'intent', {})

    // executing + failed (not completed)
    expect(mockUpdateRunState).toHaveBeenCalledTimes(2)
    expect(mockUpdateRunState.mock.calls[1][1]).toBe('failed')
  })
})

describe('spawnAgentCommand — error handling', () => {
  it('sets exitCode=1 and prints error when dispatchOneTask throws', async () => {
    mockDispatch.mockRejectedValue(new Error('adapter exploded'))

    const { spawnAgentCommand } = await import('../../src/cli/commands/spawn-agent')
    await spawnAgentCommand('coder', 'intent', {})

    expect(process.exitCode).toBe(1)
    const errOutput = consoleErrSpy.mock.calls.flat().join(' ')
    expect(errOutput).toContain('spawn-agent failed')
    expect(errOutput).toContain('adapter exploded')
  })
})

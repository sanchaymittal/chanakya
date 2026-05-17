import { describe, it, expect, vi } from 'vitest'
import { runHandler, type HandlerContext } from '../../src/slash/handlers.js'

function ctx(overrides: Partial<HandlerContext> = {}): HandlerContext {
  return {
    setActiveAgent: vi.fn(),
    setActiveModel: vi.fn(),
    showActive: vi.fn(),
    showHistory: vi.fn(),
    openAdapterSwitcher: vi.fn(),
    openModelSwitcher: vi.fn(),
    clearChat: vi.fn(),
    dispatch: vi.fn(async () => 'sub-1'),
    cancel: vi.fn(async () => ({ ok: true })),
    quit: vi.fn(),
    showHelp: vi.fn(),
    log: vi.fn(),
    ...overrides,
  }
}

describe('runHandler', () => {
  it('/codingagent <name> sets active agent', async () => {
    const c = ctx()
    await runHandler({ name: 'codingagent', args: ['codex'] }, c)
    expect(c.setActiveAgent).toHaveBeenCalledWith('codex')
  })

  it('/codingagent without args lists adapters', async () => {
    const c = ctx()
    await runHandler({ name: 'codingagent', args: [] }, c)
    expect(c.log).toHaveBeenCalledWith(expect.stringMatching(/claude-code/))
  })

  it('/adapter without args opens adapter switcher', async () => {
    const c = ctx()
    await runHandler({ name: 'adapter', args: [] }, c)
    expect(c.openAdapterSwitcher).toHaveBeenCalled()
  })

  it('/model without args opens model switcher', async () => {
    const c = ctx({ activeAgent: vi.fn(() => 'gemini') })
    await runHandler({ name: 'model', args: [] }, c)
    expect(c.openModelSwitcher).toHaveBeenCalled()
  })

  it('/model <name> sets the model for current adapter', async () => {
    const c = ctx({
      activeAgent: vi.fn(() => 'gemini'),
    })
    await runHandler({ name: 'model', args: ['gemini-2.5-flash'] }, c)
    expect(c.setActiveModel).toHaveBeenCalledWith('gemini', 'gemini-2.5-flash')
  })

  it('/active opens the active selector', async () => {
    const c = ctx()
    await runHandler({ name: 'active', args: [] }, c)
    expect(c.showActive).toHaveBeenCalled()
  })

  it('/history opens the history selector', async () => {
    const c = ctx()
    await runHandler({ name: 'history', args: [] }, c)
    expect(c.showHistory).toHaveBeenCalled()
  })

  it('/clear clears the chat view', async () => {
    const c = ctx()
    await runHandler({ name: 'clear', args: [] }, c)
    expect(c.clearChat).toHaveBeenCalled()
  })

  it('/dispatch <agent> <intent> dispatches', async () => {
    const c = ctx()
    await runHandler({ name: 'dispatch', args: ['codex', 'hello world'] }, c)
    expect(c.dispatch).toHaveBeenCalledWith('codex', 'hello world')
  })

  it('/cancel <id> cancels', async () => {
    const c = ctx()
    await runHandler({ name: 'cancel', args: ['sub-abc'] }, c)
    expect(c.cancel).toHaveBeenCalledWith('sub-abc')
  })

  it('/help shows help', async () => {
    const c = ctx()
    await runHandler({ name: 'help', args: [] }, c)
    expect(c.showHelp).toHaveBeenCalled()
  })

  it('/quit quits', async () => {
    const c = ctx()
    await runHandler({ name: 'quit', args: [] }, c)
    expect(c.quit).toHaveBeenCalled()
  })

  it('unknown command logs error', async () => {
    const c = ctx()
    await runHandler({ name: 'wat', args: [] }, c)
    expect(c.log).toHaveBeenCalledWith(expect.stringMatching(/unknown.*wat/i))
  })

  it('/cancel. calls ctx.cancelSelected when present', async () => {
    const cancelSelected = vi.fn().mockResolvedValue(undefined)
    const c = ctx({ cancelSelected })
    await runHandler({ name: 'cancel', args: ['.'] }, c)
    expect(cancelSelected).toHaveBeenCalled()
    expect(c.cancel).not.toHaveBeenCalled()
  })

  it('/cancel. logs "no selection to cancel" when cancelSelected absent', async () => {
    const c = ctx()
    await runHandler({ name: 'cancel', args: ['.'] }, c)
    expect(c.log).toHaveBeenCalledWith(expect.stringContaining('no selection'))
    expect(c.cancel).not.toHaveBeenCalled()
  })
})

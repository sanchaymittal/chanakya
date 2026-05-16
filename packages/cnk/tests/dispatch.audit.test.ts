import { afterEach, describe, expect, it, vi } from 'vitest'

describe('dispatch audit fixes', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
    vi.doUnmock('../src/adapters/index.js')
    vi.doUnmock('../src/subagent-store.js')
    vi.doUnmock('../src/event-protocol/transient-subs.js')
    vi.doUnmock('../src/event-protocol/registry.js')
  })

  it('logs both errors and avoids an unhandled rejection when the terminal append fails', async () => {
    vi.resetModules()

    const originalError = new Error('adapter exploded')
    const secondaryError = new Error('disk full')
    const appendEvent = vi
      .fn()
      .mockReturnValueOnce({
        id: 1,
        ts: new Date(0).toISOString(),
        event: {
          type: 'subagent_started',
          agent: 'mock',
          cwd: process.cwd(),
        },
      })
      .mockImplementationOnce(() => {
        throw secondaryError
      })
    const registerAborter = vi.fn()
    const deregisterAborter = vi.fn()

    vi.doMock('../src/subagent-store.js', () => ({
      appendEvent,
      registerAborter,
      deregisterAborter,
    }))

    vi.doMock('../src/adapters/index.js', () => ({
      SUPPORTED_ADAPTERS: ['mock'],
      getAdapter: vi.fn(() => ({
        start: async function*() {
          throw originalError
        },
      })),
    }))

    // Mock transient-subs and registry so createTransientSubs resolves immediately
    // without needing bootStores(). The test verifies the error-logging path when
    // the adapter throws, not the sub-creation path.
    vi.doMock('../src/event-protocol/transient-subs.js', () => ({
      createTransientSubs: vi.fn().mockResolvedValue(undefined),
    }))
    vi.doMock('../src/event-protocol/registry.js', () => ({
      getSeqStore: vi.fn(() => ({
        nextSubjectSeq: vi.fn().mockResolvedValue(1),
      })),
    }))

    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const unhandled: unknown[] = []
    const onUnhandledRejection = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandledRejection)

    try {
      const { dispatch } = await import('../src/execution/dispatch.js')
      expect(() => dispatch({ intent: 'boom', agent: 'mock', notify: [{ kind: 'file', path: '/tmp/cnk-audit-test.json' }] })).not.toThrow()

      await vi.waitFor(() => {
        expect(appendEvent).toHaveBeenCalledTimes(2)
        expect(deregisterAborter).toHaveBeenCalledTimes(1)
        expect(consoleError).toHaveBeenCalledTimes(1)
      })

      expect(unhandled).toEqual([])

      const [message, loggedOriginalError, loggedSecondaryError] =
        consoleError.mock.calls[0]!
      expect(message).toMatch(/failed to append terminal error event/i)
      expect(loggedOriginalError).toBe(originalError)
      expect(loggedSecondaryError).toBe(secondaryError)
    } finally {
      process.off('unhandledRejection', onUnhandledRejection)
    }
  }, 40_000)
})

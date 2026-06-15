import { afterEach, describe, expect, it, vi } from 'vitest'

describe('dispatch audit fixes', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
    vi.doUnmock('@sanchaymittal/cnk-adapters')
    vi.doUnmock('@sanchaymittal/cnk-storage')
    vi.doUnmock('@sanchaymittal/cnk-event')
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

    vi.doMock('@sanchaymittal/cnk-storage', () => ({
      appendEvent,
      registerAborter,
      deregisterAborter,
    }))

    vi.doMock('@sanchaymittal/cnk-adapters', () => ({
      SUPPORTED_ADAPTERS: ['mock'],
      resolveDispatchModel: vi.fn(() => 'mock-model'),
      selectRouteType: vi.fn(() => ({ routeType: 'relay' })),
      // buildEffectiveSpec (daemon) calls this to fold legacy skillManifest into the spec.
      mergeLegacySkillManifest: vi.fn((spec) => spec),
      getAdapter: vi.fn(() => ({
        start: async function*() {
          throw originalError
        },
      })),
    }))

    // Mock transient-subs and registry so createTransientSubs resolves immediately
    // without needing bootStores(). The test verifies the error-logging path when
    // the adapter throws, not the sub-creation path.
    vi.doMock('@sanchaymittal/cnk-event', () => ({
      createTransientSubs: vi.fn().mockResolvedValue(undefined),
      getSeqStore: vi.fn(() => ({
        nextSubjectSeq: vi.fn().mockResolvedValue(1),
      })),
      buildTerminalEnvelope: vi.fn(() => ({ specversion: '1.0', data: {} })),
      emit: vi.fn().mockResolvedValue(undefined),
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

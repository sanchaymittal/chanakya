import { describe, it, expect, vi } from 'vitest'
import { DaemonClient } from '../../src/daemon/client.js'

describe('DaemonClient', () => {
  it('dispatches with intent + agent + cwd, returns subagentId', async () => {
    const calls: Array<{ method: string; params: unknown }> = []
    const fakeUds = {
      call: async <T>(method: string, params: unknown): Promise<T> => {
        calls.push({ method, params })
        return { subagentId: 'abc-123' } as T
      },
      close: async () => {},
    }
    const client = new DaemonClient(fakeUds as never)
    const id = await client.dispatch({ agent: 'claude-code', intent: 'hello', cwd: '/tmp' })
    expect(id).toBe('abc-123')
    expect(calls).toEqual([
      { method: 'dispatch', params: { agent: 'claude-code', intent: 'hello', cwd: '/tmp' } },
    ])
  })

  it('cancels by subagentId with optional reason', async () => {
    const calls: Array<{ method: string; params: unknown }> = []
    const fakeUds = {
      call: async <T>(method: string, params: unknown): Promise<T> => {
        calls.push({ method, params })
        return { ok: true } as T
      },
      close: async () => {},
    }
    const client = new DaemonClient(fakeUds as never)
    await client.cancel('abc-123', 'user requested')
    expect(calls).toEqual([
      { method: 'cancel', params: { subagentId: 'abc-123', reason: 'user requested' } },
    ])
  })
})

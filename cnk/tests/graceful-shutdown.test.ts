import { describe, it, expect } from 'vitest'
import { drainAndExit } from '../src/daemon/graceful-shutdown.js'

describe('graceful-shutdown', () => {
  it('waits for in-flight RPCs then resolves', async () => {
    let inFlight = 2
    const finished: number[] = []
    const drain = drainAndExit({
      timeoutMs: 1000,
      countInFlight: () => inFlight,
      onTimeout: () => { throw new Error('should not time out') },
    })
    await new Promise((r) => setTimeout(r, 100)); inFlight--; finished.push(1)
    await new Promise((r) => setTimeout(r, 100)); inFlight--; finished.push(2)
    await drain
    expect(finished).toEqual([1, 2])
  })

  it('forces exit after timeout', async () => {
    let timedOut = false
    await drainAndExit({ timeoutMs: 50, countInFlight: () => 1, onTimeout: () => { timedOut = true } })
    expect(timedOut).toBe(true)
  })
})

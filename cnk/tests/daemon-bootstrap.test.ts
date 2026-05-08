import { describe, it, expect } from 'vitest'
import { startDaemon } from '../src/daemon/index.js'
import { getRegistry } from '../src/event-protocol/registry.js'

describe('startDaemon', () => {
  it('returns a handle with close()', async () => {
    const handle = await startDaemon({ inProcess: true })
    expect(handle).toHaveProperty('close')
    expect(typeof handle.close).toBe('function')
    await handle.close()
  })

  it('boots the event-protocol registry + GC tick', async () => {
    const handle = await startDaemon({ inProcess: true })
    const reg = getRegistry()
    expect(reg).toBeDefined()
    expect(handle).toHaveProperty('gcTickHandle')
    await handle.close()
  })
})

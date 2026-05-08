import { describe, it, expect } from 'vitest'
import { spawnSubagent } from '../src/daemon/spawn-subagent.js'

describe('subagent survival', () => {
  it('detached child outlives parent fork', async () => {
    const child = spawnSubagent('node', ['-e', 'setInterval(()=>{}, 1000)'])
    expect(child.pid).toBeGreaterThan(0)
    const pid = child.pid as number
    child.unref()
    await new Promise((r) => setTimeout(r, 100))
    let alive = true
    try { process.kill(pid, 0) } catch { alive = false }
    expect(alive).toBe(true)
    process.kill(pid, 'SIGKILL')
  })
})

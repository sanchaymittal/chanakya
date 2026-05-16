import { describe, it, expect, vi } from 'vitest'
import type { ChildProcess } from 'node:child_process'
import { resolveBunExecutable, spawnBunDetached } from '../src/runtime/process.js'

describe('runtime process helpers', () => {
  it('prefers the current Bun executable when running under Bun', () => {
    expect(resolveBunExecutable()).toBe(process.execPath)
  })

  it('spawns a detached Bun child with ignore stdio by default', () => {
    const unref = vi.fn()
    const child = { unref } as unknown as ChildProcess
    const spawnFn = vi.fn(() => child)

    const result = spawnBunDetached(['--version'], {
      spawnFn,
      env: { CNK_HOME: '/tmp/cnk-runtime-test' },
    })

    expect(result).toBe(child)
    expect(spawnFn).toHaveBeenCalledWith(
      process.execPath,
      ['--version'],
      expect.objectContaining({
        detached: true,
        stdio: 'ignore',
        env: { CNK_HOME: '/tmp/cnk-runtime-test' },
      }),
    )
    expect(unref).toHaveBeenCalled()
  })
})

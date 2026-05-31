import { describe, it, expect, vi } from 'vitest'
import type { ChildProcess } from 'node:child_process'
import { delimiter } from 'node:path'
import { buildDaemonSpawnEnv, resolveBunExecutable, spawnBunDetached } from '../src/runtime/process.js'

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

  it('builds a daemon env with caller PATH, explicit extras, and common user CLI bins', () => {
    const env = buildDaemonSpawnEnv({
      HOME: '/Users/tester',
      PATH: `/usr/bin${delimiter}/bin${delimiter}/usr/bin`,
      CNK_EXTRA_PATH: `/custom/bin${delimiter}/usr/bin`,
      CNK_HOME: '/tmp/cnk-runtime-test',
    })

    expect(env.CNK_HOME).toBe('/tmp/cnk-runtime-test')
    expect(env.PATH?.split(delimiter).slice(0, 4)).toEqual([
      '/usr/bin',
      '/bin',
      '/custom/bin',
      '/Users/tester/.bun/bin',
    ])
    expect(env.PATH?.split(delimiter)).toContain('/opt/homebrew/bin')
    expect(env.PATH?.split(delimiter)).toContain('/usr/local/bin')
    expect(env.PATH?.split(delimiter).filter((entry) => entry === '/usr/bin')).toHaveLength(1)
    expect(env.CNK_EXTRA_PATH).toBeUndefined()
  })
})

import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as path from 'path'
import * as os from 'os'

// Build an in-memory "filesystem" the fs/promises mock will serve from.
const memFs = new Map<string, string>()

vi.mock('fs/promises', () => ({
  readFile: vi.fn(async (p: string) => {
    if (!memFs.has(p)) {
      const err: any = new Error('ENOENT')
      err.code = 'ENOENT'
      throw err
    }
    return memFs.get(p)!
  }),
  writeFile: vi.fn(async (p: string, data: string) => {
    memFs.set(p, data)
  }),
  mkdir: vi.fn(async () => undefined),
  unlink: vi.fn(async (p: string) => {
    if (!memFs.has(p)) {
      const err: any = new Error('ENOENT')
      err.code = 'ENOENT'
      throw err
    }
    memFs.delete(p)
  }),
  rename: vi.fn(async (src: string, dest: string) => {
    if (!memFs.has(src)) {
      const err: any = new Error('ENOENT')
      err.code = 'ENOENT'
      throw err
    }
    memFs.set(dest, memFs.get(src)!)
    memFs.delete(src)
  }),
}))

// child_process.execFile — we feed stdout and optionally throw.
const execFileImpl = {
  // arbitrary default; tests override per-case.
  run: (_cli: string, _args: string[]): { stdout: string } => ({ stdout: '' }),
  fail: false,
}

vi.mock('child_process', () => ({
  execFile: vi.fn((cli: string, args: string[], cb: Function) => {
    if (execFileImpl.fail) {
      cb(new Error('spawn failed'))
      return
    }
    const { stdout } = execFileImpl.run(cli, args)
    cb(null, stdout, '')
  }),
}))

const HOME = os.homedir()
const cachePath = (name: string) => path.join(HOME, '.chanakya', 'cache', `${name}-models.json`)

describe('models-cache', () => {
  beforeEach(async () => {
    memFs.clear()
    execFileImpl.fail = false
    execFileImpl.run = () => ({ stdout: '' })
    vi.resetModules()
    // clear spy call history across tests (vi.mock's fn is shared)
    const { execFile } = await import('child_process')
    vi.mocked(execFile).mockClear()
    // ensure CHANAKYA_HOME isn't overriding HOME during tests
    delete process.env.CHANAKYA_HOME
  })

  it('fresh fetch writes cache file with fetchedAt + models', async () => {
    execFileImpl.run = () => ({ stdout: 'opencode/alpha\nopencode/beta\n' })
    const { getModelsForAgent } = await import('../../src/agents/models-cache')

    const models = await getModelsForAgent('opencode')

    expect(models.map((m) => m.id)).toEqual(['opencode/alpha', 'opencode/beta'])
    expect(memFs.has(cachePath('opencode'))).toBe(true)
    const payload = JSON.parse(memFs.get(cachePath('opencode'))!)
    expect(typeof payload.fetchedAt).toBe('string')
    expect(payload.models.length).toBe(2)
  })

  it('cache hit within 24h TTL skips CLI spawn', async () => {
    const { execFile } = await import('child_process')
    memFs.set(
      cachePath('opencode'),
      JSON.stringify({
        fetchedAt: new Date().toISOString(),
        models: [{ id: 'opencode/cached-only', description: '' }],
      })
    )
    const { getModelsForAgent } = await import('../../src/agents/models-cache')

    const models = await getModelsForAgent('opencode')

    expect(models).toEqual([{ id: 'opencode/cached-only', description: '' }])
    expect(vi.mocked(execFile)).not.toHaveBeenCalled()
  })

  it('TTL expired — re-fetches and replaces cache', async () => {
    const longAgo = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString() // 48h old
    memFs.set(
      cachePath('opencode'),
      JSON.stringify({
        fetchedAt: longAgo,
        models: [{ id: 'opencode/stale', description: '' }],
      })
    )
    execFileImpl.run = () => ({ stdout: 'opencode/fresh\n' })
    const { execFile } = await import('child_process')
    const { getModelsForAgent } = await import('../../src/agents/models-cache')

    const models = await getModelsForAgent('opencode')

    expect(models.map((m) => m.id)).toEqual(['opencode/fresh'])
    expect(vi.mocked(execFile)).toHaveBeenCalled()
    const payload = JSON.parse(memFs.get(cachePath('opencode'))!)
    expect(payload.models[0].id).toBe('opencode/fresh')
    expect(payload.fetchedAt).not.toBe(longAgo)
  })

  it('fetch failure with stale cache returns cached models (graceful-degrade)', async () => {
    const longAgo = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()
    memFs.set(
      cachePath('opencode'),
      JSON.stringify({
        fetchedAt: longAgo,
        models: [{ id: 'opencode/stale-but-better-than-nothing', description: '' }],
      })
    )
    execFileImpl.fail = true
    const { getModelsForAgent } = await import('../../src/agents/models-cache')

    const models = await getModelsForAgent('opencode')

    expect(models.map((m) => m.id)).toEqual(['opencode/stale-but-better-than-nothing'])
  })

  it('fetch failure without any cache returns empty array (never throws)', async () => {
    execFileImpl.fail = true
    const { getModelsForAgent } = await import('../../src/agents/models-cache')

    const models = await getModelsForAgent('opencode')
    expect(models).toEqual([])
  })

  it('refreshModels wipes cache and re-fetches', async () => {
    memFs.set(
      cachePath('opencode'),
      JSON.stringify({
        fetchedAt: new Date().toISOString(),
        models: [{ id: 'opencode/old', description: '' }],
      })
    )
    execFileImpl.run = () => ({ stdout: 'opencode/new\n' })
    const { refreshModels } = await import('../../src/agents/models-cache')

    const models = await refreshModels('opencode')

    expect(models.map((m) => m.id)).toEqual(['opencode/new'])
    const payload = JSON.parse(memFs.get(cachePath('opencode'))!)
    expect(payload.models[0].id).toBe('opencode/new')
  })

  it('refreshModels tolerates missing cache file (no ENOENT bubble)', async () => {
    execFileImpl.run = () => ({ stdout: 'opencode/new\n' })
    const { refreshModels } = await import('../../src/agents/models-cache')

    const models = await refreshModels('opencode')
    expect(models.map((m) => m.id)).toEqual(['opencode/new'])
  })

  it('parser filters blank lines and noise lines starting with non-word chars', async () => {
    execFileImpl.run = () => ({
      stdout:
        '\n' +
        '# a comment line\n' +
        '  \n' +
        'opencode/good-1\n' +
        '- not a model\n' +
        'opencode/good-2\n',
    })
    const { refreshModels } = await import('../../src/agents/models-cache')

    const models = await refreshModels('opencode')
    expect(models.map((m) => m.id)).toEqual(['opencode/good-1', 'opencode/good-2'])
  })
})

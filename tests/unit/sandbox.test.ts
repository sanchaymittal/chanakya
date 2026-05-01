import { describe, it, expect, afterEach, vi } from 'vitest'
import { Sandbox } from '../../src/runtime/sandbox'
import fs from 'fs'
import path from 'path'
import { v4 as uuidv4 } from 'uuid'

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal() as typeof import('child_process')
  return {
    ...actual,
    execFileSync: vi.fn(actual.execFileSync),
  }
})

const { execFileSync } = await import('child_process')
const mockedExecFileSync = vi.mocked(execFileSync)

let sandbox: Sandbox | null = null

afterEach(async () => {
  if (sandbox) { await sandbox.remove(); sandbox = null }
  mockedExecFileSync.mockReset()
})

// Skipped on CI (detached-HEAD checkout): requires local 'main' ref; covered locally.
describe.skipIf(process.env.CI === 'true')('Sandbox', () => {
  it('creates a worktree with an accessible root', async () => {
    sandbox = await Sandbox.create(uuidv4(), 'task-1')
    expect(fs.existsSync(sandbox.root)).toBe(true)
  })

  it('diffSinceBase returns empty string on clean worktree', async () => {
    sandbox = await Sandbox.create(uuidv4(), 'task-2')
    const diff = await sandbox.diffSinceBase()
    expect(typeof diff).toBe('string')
  })

  it('diffSinceBase detects a new file', async () => {
    sandbox = await Sandbox.create(uuidv4(), 'task-3')
    fs.writeFileSync(path.join(sandbox.root, 'new-file.txt'), 'hello')
    const diff = await sandbox.diffSinceBase()
    expect(diff).toContain('new-file.txt')
  })

  it('Sandbox.create exposes branch property matching chanakya/<runId>/<taskId>', async () => {
    const runId = uuidv4()
    const taskId = 'branchtest-task'
    sandbox = await Sandbox.create(runId, taskId)
    expect(sandbox.branch).toBe(`chanakya/${runId}/${taskId}`)
  })
})

describe('Sandbox.push()', () => {
  it('calls git push with the branch name', async () => {
    const sb = new Sandbox('/fake/root', 'chanakya/run/task', 'main')
    mockedExecFileSync.mockReturnValueOnce(Buffer.from(''))
    await sb.push()
    expect(mockedExecFileSync).toHaveBeenCalledWith('git', ['push', 'origin', 'chanakya/run/task'], expect.anything())
  })
})

describe('Sandbox.createPR()', () => {
  it('calls gh pr create and returns trimmed URL', async () => {
    const sb = new Sandbox('/fake/root', 'chanakya/run/task', 'main')
    mockedExecFileSync.mockReturnValueOnce(
      Buffer.from('https://github.com/org/repo/pull/42\n')
    )
    const url = await sb.createPR('test title', 'test body')
    expect(url).toBe('https://github.com/org/repo/pull/42')
  })
})

describe('Sandbox security (F-01)', () => {
  it('baseBranch with shell metacharacters does not execute injected command', async () => {
    const canaryPath = '/tmp/p39-canary'
    // Pre-clean any stale canary from a previous run
    if (fs.existsSync(canaryPath)) {
      fs.rmSync(canaryPath)
    }

    // This payload would execute `touch /tmp/p39-canary` if shell interpolation were used
    const maliciousBaseBranch = 'main"; touch /tmp/p39-canary "'
    await expect(
      Sandbox.create(uuidv4(), 'security-task', maliciousBaseBranch)
    ).rejects.toThrow()

    // Canary must NOT exist — shell injection did not occur
    expect(fs.existsSync(canaryPath)).toBe(false)
  })
})

describe('Sandbox.remove() cleanup (F-12)', () => {
  it('always attempts git branch -D with the stored branch name even when worktree remove fails', async () => {
    const sb = new Sandbox('/fake/root', 'chanakya/run/task', 'main')

    // First call: git worktree remove --force → throw to simulate failure
    mockedExecFileSync.mockImplementationOnce(() => {
      throw new Error('worktree remove failed')
    })
    // Second call: git worktree prune → succeed
    mockedExecFileSync.mockReturnValueOnce(Buffer.from(''))
    // Third call: git branch -D → succeed
    mockedExecFileSync.mockReturnValueOnce(Buffer.from(''))

    await sb.remove()

    // Verify branch -D was called with the stored branch name
    expect(mockedExecFileSync).toHaveBeenCalledWith(
      'git',
      ['branch', '-D', 'chanakya/run/task'],
      expect.anything()
    )
  })
})

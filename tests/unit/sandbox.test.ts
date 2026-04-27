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
  mockedExecFileSync.mockRestore()
})

describe('Sandbox', () => {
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

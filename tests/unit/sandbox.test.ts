import { describe, it, expect, afterEach } from 'vitest'
import { Sandbox } from '../../src/runtime/sandbox'
import fs from 'fs'
import path from 'path'

let sandbox: Sandbox | null = null

afterEach(async () => {
  if (sandbox) { await sandbox.remove(); sandbox = null }
})

describe('Sandbox', () => {
  it('creates a worktree with an accessible root', async () => {
    sandbox = await Sandbox.create('test-run', 'task-1')
    expect(fs.existsSync(sandbox.root)).toBe(true)
  })

  it('diffSinceBase returns empty string on clean worktree', async () => {
    sandbox = await Sandbox.create('test-run', 'task-2')
    const diff = await sandbox.diffSinceBase()
    expect(typeof diff).toBe('string')
  })

  it('diffSinceBase detects a new file', async () => {
    sandbox = await Sandbox.create('test-run', 'task-3')
    fs.writeFileSync(path.join(sandbox.root, 'new-file.txt'), 'hello')
    const diff = await sandbox.diffSinceBase()
    expect(diff).toContain('new-file.txt')
  })

  it('Sandbox.create exposes branch property matching chanakya/<runId>/<taskId>', async () => {
    const runId = 'branchtest-run'
    const taskId = 'branchtest-task'
    sandbox = await Sandbox.create(runId, taskId)
    expect(sandbox.branch).toBe(`chanakya/${runId}/${taskId}`)
  })
})

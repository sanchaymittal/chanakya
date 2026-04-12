import { describe, it, expect } from 'vitest'
import { Session } from '../../../src/runtime/session'
import type { ToolContext } from '../../../src/tools/index'
import os from 'os'
import fs from 'fs'
import path from 'path'

function makeCtx(): ToolContext {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-test-'))
  return { sandboxRoot: dir, session: new Session('sig-run', 'task-1') }
}

describe('task_complete', () => {
  it('marks the session complete and returns ok', async () => {
    const { taskComplete } = await import('../../../src/tools/task-complete')
    const ctx = makeCtx()
    const result = await taskComplete({ summary: 'all done' }, ctx)
    expect(result).toBe('ok')
    expect(ctx.session.isComplete()).toBe(true)
    expect(ctx.session.completionSummary).toBe('all done')
  })
})

describe('git_diff', () => {
  it('returns a string (possibly empty outside a git worktree)', async () => {
    const { gitDiff } = await import('../../../src/tools/git-diff')
    const ctx = makeCtx()
    const result = await gitDiff({}, ctx)
    expect(typeof result).toBe('string')
  })
})

describe('graphify_query', () => {
  it('returns a string result (graph may be empty)', async () => {
    const { graphifyQuery } = await import('../../../src/tools/graphify-query')
    const ctx = makeCtx()
    const result = await graphifyQuery({ question: 'what is this project', files: [] }, ctx)
    expect(typeof result).toBe('string')
  })
})

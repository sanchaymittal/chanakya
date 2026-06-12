import { describe, expect, it, vi } from 'vitest'
import { runWorktreeCli } from '../src/cli/worktree.js'

describe('cnk worktree CLI subcommand', () => {
  it('rejects worktree create with missing arguments', async () => {
    let stderr = ''
    const writeErr = (s: string) => {
      stderr += s
    }
    const code = await runWorktreeCli(['create'], { writeErr })
    expect(code).toBe(1)
    expect(stderr).toContain('usage: cnk worktree create')
  })

  it('rejects worktree create if commit-ish starts with -', async () => {
    let stderr = ''
    const writeErr = (s: string) => {
      stderr += s
    }
    const code = await runWorktreeCli(['create', '/tmp/wt', '-f'], { writeErr })
    expect(code).toBe(1)
    expect(stderr).toContain('invalid commit-ish')
  })

  it('rejects worktree create if path starts with -', async () => {
    let stderr = ''
    const writeErr = (s: string) => {
      stderr += s
    }
    const code = await runWorktreeCli(['create', '--lock', 'main'], { writeErr })
    expect(code).toBe(1)
    expect(stderr).toContain('invalid path')
  })

  it('rejects worktree rm with missing arguments', async () => {
    let stderr = ''
    const writeErr = (s: string) => {
      stderr += s
    }
    const code = await runWorktreeCli(['rm'], { writeErr })
    expect(code).toBe(1)
    expect(stderr).toContain('usage: cnk worktree rm')
  })

  it('rejects worktree rm if path starts with -', async () => {
    let stderr = ''
    const writeErr = (s: string) => {
      stderr += s
    }
    const code = await runWorktreeCli(['rm', '--force'], { writeErr })
    expect(code).toBe(1)
    expect(stderr).toContain('invalid path')
  })

  it('invokes git worktree add on success', async () => {
    let stdout = ''
    const writeOut = (s: string) => {
      stdout += s
    }
    const execFileFn = vi.fn().mockResolvedValue({ stdout: '', stderr: '' })

    const code = await runWorktreeCli(['create', '/tmp/wt', 'main'], {
      writeOut,
      execFileFn,
    })

    expect(code).toBe(0)
    expect(execFileFn).toHaveBeenCalledWith('git', ['worktree', 'add', '/tmp/wt', 'main'])
    expect(JSON.parse(stdout.trim())).toEqual({
      ok: true,
      path: '/tmp/wt',
      commitIsh: 'main',
    })
  })

  it('invokes git worktree remove on success', async () => {
    let stdout = ''
    const writeOut = (s: string) => {
      stdout += s
    }
    const execFileFn = vi.fn().mockResolvedValue({ stdout: '', stderr: '' })

    const code = await runWorktreeCli(['rm', '/tmp/wt'], {
      writeOut,
      execFileFn,
    })

    expect(code).toBe(0)
    expect(execFileFn).toHaveBeenCalledWith('git', ['worktree', 'remove', '--force', '/tmp/wt'])
    expect(JSON.parse(stdout.trim())).toEqual({
      ok: true,
      path: '/tmp/wt',
      removed: true,
    })
  })
})

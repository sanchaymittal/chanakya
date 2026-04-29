import { describe, it, expect } from 'vitest'
import { execSync } from 'node:child_process'

function run(args: string): { stdout: string; stderr: string; code: number } {
  try {
    const stdout = execSync(`npx tsx src/cli/index.ts ${args}`, {
      stdio: ['pipe', 'pipe', 'pipe'],
    }).toString()
    return { stdout, stderr: '', code: 0 }
  } catch (e: any) {
    return {
      stdout: (e.stdout ?? '').toString(),
      stderr: (e.stderr ?? '').toString(),
      code: e.status ?? 1,
    }
  }
}

describe('chanakya serve', () => {
  it('--help mentions --stdio', () => {
    const { stdout, code } = run('serve --help')
    expect(code).toBe(0)
    expect(stdout).toMatch(/--stdio/)
  })

  it('serve (without --stdio) exits 1 with documented error', () => {
    const { stderr, code } = run('serve')
    expect(code).toBe(1)
    expect(stderr).toMatch(/Only --stdio mode is supported/)
  })
})

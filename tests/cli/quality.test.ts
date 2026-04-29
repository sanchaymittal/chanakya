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

describe('chanakya quality', () => {
  it('--help mentions <run-id>', () => {
    const { stdout, code } = run('quality --help')
    expect(code).toBe(0)
    expect(stdout).toMatch(/<run-id>/)
  })

  it('quality <bogus-uuid> exits 1 with "Run not found"', () => {
    const { stderr, code } = run('quality 00000000-0000-0000-0000-000000000000')
    expect(code).toBe(1)
    expect(stderr).toMatch(/Run not found/)
  })
})

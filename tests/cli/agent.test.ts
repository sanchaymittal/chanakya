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

describe('chanakya agent', () => {
  it('--help lists probe and refresh subcommands', () => {
    const { stdout, code } = run('agent --help')
    expect(code).toBe(0)
    expect(stdout).toMatch(/probe/)
    expect(stdout).toMatch(/refresh/)
  })

  it('agent probe nonexistent-agent exits 1 with "Unknown agent"', () => {
    const { stderr, code } = run('agent probe nonexistent-agent')
    expect(code).toBe(1)
    expect(stderr).toMatch(/Unknown agent/)
  })

  it('agent refresh nonexistent-agent exits 1 with "Unknown agent"', () => {
    const { stderr, code } = run('agent refresh nonexistent-agent')
    expect(code).toBe(1)
    expect(stderr).toMatch(/Unknown agent/)
  })
})

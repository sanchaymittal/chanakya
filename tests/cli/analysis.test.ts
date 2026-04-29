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

describe('chanakya analysis', () => {
  it('--help exits 0 and lists list subcommand + --judge option', () => {
    const { stdout, code } = run('analysis --help')
    expect(code).toBe(0)
    expect(stdout).toMatch(/list/)
    expect(stdout).toMatch(/--judge/)
  })

  it('analysis list --help mentions --last', () => {
    const { stdout, code } = run('analysis list --help')
    expect(code).toBe(0)
    expect(stdout).toMatch(/--last/)
  })
})

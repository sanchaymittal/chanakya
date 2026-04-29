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

describe('chanakya list', () => {
  it('--help lists --intent, --effort, --json', () => {
    const { stdout, code } = run('list --help')
    expect(code).toBe(0)
    expect(stdout).toMatch(/--intent/)
    expect(stdout).toMatch(/--effort/)
    expect(stdout).toMatch(/--json/)
  })

  it('list --intent badvalue exits 1 with "Invalid intent"', () => {
    const { stderr, code } = run('list --intent badvalue')
    expect(code).toBe(1)
    expect(stderr).toMatch(/Invalid intent/)
  })

  it('list --json exits 0 and parses to a non-empty array', () => {
    const { stdout, code } = run('list --json')
    expect(code).toBe(0)
    const parsed = JSON.parse(stdout)
    expect(Array.isArray(parsed)).toBe(true)
    expect(parsed.length).toBeGreaterThan(0)
  })
})

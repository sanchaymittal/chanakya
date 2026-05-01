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

describe('chanakya replay', () => {
  it('--help lists --json, --expand-results, --expand', () => {
    const { stdout, code } = run('replay --help')
    expect(code).toBe(0)
    expect(stdout).toMatch(/--json/)
    expect(stdout).toMatch(/--expand-results/)
    expect(stdout).toMatch(/--expand/)
  })

  // Skipped on CI: preflight() exits 4 when no agent CLIs installed; covered locally.
  it.skipIf(process.env.CI === 'true')('replay <bogus-uuid> exits 0 with "No events found"', () => {
    const { stdout, code } = run('replay 00000000-0000-0000-0000-000000000000')
    expect(code).toBe(0)
    expect(stdout).toMatch(/No events found/)
  })
})

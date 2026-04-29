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

describe('chanakya run-stream', () => {
  it('--help lists --follow, --json, --expand-results, --expand', () => {
    const { stdout, code } = run('run-stream --help')
    expect(code).toBe(0)
    expect(stdout).toMatch(/--follow/)
    expect(stdout).toMatch(/--json/)
    expect(stdout).toMatch(/--expand-results/)
    expect(stdout).toMatch(/--expand/)
  })
})

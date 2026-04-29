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

describe('chanakya observe', () => {
  it('--help lists --endpoint, --events-dir, --since, --quiet', () => {
    const { stdout, code } = run('observe --help')
    expect(code).toBe(0)
    expect(stdout).toMatch(/--endpoint/)
    expect(stdout).toMatch(/--events-dir/)
    expect(stdout).toMatch(/--since/)
    expect(stdout).toMatch(/--quiet/)
  })
})

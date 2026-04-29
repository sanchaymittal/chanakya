import { describe, it, expect } from 'vitest'
import { execSync } from 'node:child_process'
import path from 'node:path'

const CLI = path.resolve(__dirname, '..', '..', 'src/cli/index.ts')

function run(args: string): { stdout: string; stderr: string; code: number } {
  try {
    const stdout = execSync(`npx tsx ${CLI} ${args}`, {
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

describe('chanakya status', () => {
  it('--help mentions [run-id]', () => {
    const { stdout, code } = run('status --help')
    expect(code).toBe(0)
    expect(stdout).toMatch(/\[run-id\]/)
  })

  it('status (no runs, in-memory db from vitest config) exits 0 with "No runs found"', () => {
    const { stdout, code } = run('status')
    expect(code).toBe(0)
    expect(stdout).toMatch(/No runs found/)
  })

  it('status <bogus-uuid> exits 1 with "Run not found"', () => {
    const { stderr, code } = run('status 00000000-0000-0000-0000-000000000000')
    expect(code).toBe(1)
    expect(stderr).toMatch(/Run not found/)
  })
})

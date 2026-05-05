import { describe, it, expect } from 'vitest'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function run(args: string, cwd?: string): { stdout: string; stderr: string; code: number } {
  try {
    const stdout = execSync(`npx tsx src/cli/index.ts ${args}`, {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd,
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

describe('chanakya usage', () => {
  it('--help lists --since, --json, --last, --live', () => {
    const { stdout, code } = run('usage --help')
    expect(code).toBe(0)
    expect(stdout).toMatch(/--since/)
    expect(stdout).toMatch(/--json/)
    expect(stdout).toMatch(/--last/)
    expect(stdout).toMatch(/--live/)
  })

  it('usage --json --last 1 (empty tmp dir) exits 0 with JSON array', () => {
    const repoRoot = path.resolve(__dirname, '..', '..')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-usage-'))
    try {
      // Resolve npx path-relative invocation against the chanakya repo: we run
      // `npx` from tmp but pass the script absolute path by re-invoking through
      // tsx with the source file resolved.
      const stdout = execSync(
        `npx tsx ${path.join(repoRoot, 'src/cli/index.ts')} usage --json --last 1`,
        { stdio: ['pipe', 'pipe', 'pipe'], cwd: tmp }
      ).toString()
      const parsed = JSON.parse(stdout)
      expect(Array.isArray(parsed)).toBe(true)
      expect(parsed.length).toBe(0)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

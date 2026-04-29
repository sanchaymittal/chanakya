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

describe('chanakya cache', () => {
  it('--help lists invalidate subcommand', () => {
    const { stdout, code } = run('cache --help')
    expect(code).toBe(0)
    expect(stdout).toMatch(/invalidate/)
  })

  it('cache invalidate --help mentions --scope', () => {
    const { stdout, code } = run('cache invalidate --help')
    expect(code).toBe(0)
    expect(stdout).toMatch(/--scope/)
  })

  it('cache invalidate --scope without colon exits 1', () => {
    const { stderr, code } = run('cache invalidate --scope notacolon')
    expect(code).toBe(1)
    expect(stderr).toMatch(/agent:model/)
  })
})

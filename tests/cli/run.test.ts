import { describe, it, expect, vi } from 'vitest'
import { execSync } from 'node:child_process'

describe('chanakya run flag validation', () => {
  it('--max-input-price abc exits 1 with Invalid error', () => {
    let stderr = ''
    let exitCode = 0
    try {
      execSync('npx tsx src/cli/index.ts run --max-input-price abc "test intent"', { stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (e: any) {
      exitCode = e.status ?? 1
      stderr = (e.stderr ?? '').toString()
    }
    expect(exitCode).toBe(1)
    expect(stderr).toMatch(/Invalid/)
  })

  it('--max-output-price abc exits 1 with Invalid error', () => {
    let stderr = ''
    let exitCode = 0
    try {
      execSync('npx tsx src/cli/index.ts run --max-output-price abc "test intent"', { stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (e: any) {
      exitCode = e.status ?? 1
      stderr = (e.stderr ?? '').toString()
    }
    expect(exitCode).toBe(1)
    expect(stderr).toMatch(/Invalid/)
  })
})

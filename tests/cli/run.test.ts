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

  // ─── --tool-call-timeout-overrides per-value validation ─────────────────────

  it('--tool-call-timeout-overrides with string value exits 1 with clear error', () => {
    // {"Bash":"300"} — value is a string, not a number. Must be rejected.
    let stderr = ''
    let exitCode = 0
    try {
      execSync(
        `npx tsx src/cli/index.ts run --tool-call-timeout-overrides '{"Bash":"300"}' "test intent"`,
        { stdio: ['pipe', 'pipe', 'pipe'] }
      )
    } catch (e: any) {
      exitCode = e.status ?? 1
      stderr = (e.stderr ?? '').toString()
    }
    expect(exitCode).toBe(1)
    expect(stderr).toMatch(/--tool-call-timeout-overrides/)
    expect(stderr).toMatch(/"Bash"/)
  })

  it('--tool-call-timeout-overrides with negative value exits 1 with clear error', () => {
    // {"Bash":-5} — negative value. Must be rejected.
    let stderr = ''
    let exitCode = 0
    try {
      execSync(
        `npx tsx src/cli/index.ts run --tool-call-timeout-overrides '{"Bash":-5}' "test intent"`,
        { stdio: ['pipe', 'pipe', 'pipe'] }
      )
    } catch (e: any) {
      exitCode = e.status ?? 1
      stderr = (e.stderr ?? '').toString()
    }
    expect(exitCode).toBe(1)
    expect(stderr).toMatch(/--tool-call-timeout-overrides/)
    expect(stderr).toMatch(/"Bash"/)
    expect(stderr).toMatch(/-5/)
  })

  it('--tool-call-timeout-overrides with valid values passes validation', () => {
    // {"Bash":300,"WebSearch":120} — all valid. Should pass validation (preflight
    // may still exit for other reasons, so we only check it does NOT fail with our
    // validation error message).
    let stderr = ''
    let exitCode = 0
    try {
      execSync(
        `npx tsx src/cli/index.ts run --tool-call-timeout-overrides '{"Bash":300,"WebSearch":120}' --publish-mode none "test intent"`,
        { stdio: ['pipe', 'pipe', 'pipe'], timeout: 5000 }
      )
    } catch (e: any) {
      exitCode = e.status ?? 1
      stderr = (e.stderr ?? '').toString()
    }
    // The validation error specifically mentions invalid value — that must NOT appear.
    expect(stderr).not.toMatch(/invalid value for/)
  })
})

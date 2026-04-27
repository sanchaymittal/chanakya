import { describe, it, expect } from 'vitest'
import { execSync } from 'node:child_process'
describe('chanakya select', () => {
  it('--help lists options', () => {
    const out = execSync('npx tsx src/cli/index.ts select --help').toString()
    expect(out).toMatch(/--intent/)
    expect(out).toMatch(/--effort/)
    expect(out).toMatch(/--json/)
  })
})

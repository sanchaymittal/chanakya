import { describe, it, expect } from 'vitest'
import { execSync } from 'node:child_process'
describe('chanakya decisions', () => {
  it('--help lists subcommands', () => {
    const out = execSync('npx tsx src/cli/index.ts decisions --help').toString()
    expect(out).toMatch(/list/)
    expect(out).toMatch(/clear/)
  })
})

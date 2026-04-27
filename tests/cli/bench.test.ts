import { describe, it, expect } from 'vitest'
import { execSync } from 'node:child_process'
describe('chanakya bench', () => {
  it('--help lists subcommands', () => {
    // Note: This relies on bin being linked or dist/ being built
    const out = execSync('npx tsx src/cli/index.ts bench --help').toString()
    expect(out).toMatch(/fetch/)
    expect(out).toMatch(/show/)
    expect(out).toMatch(/clear/)
    expect(out).toMatch(/categories/)
    expect(out).toMatch(/resolve/)
  })
})

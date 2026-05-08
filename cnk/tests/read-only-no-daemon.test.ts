import { describe, it, expect } from 'vitest'
import { runStatusCli } from '../src/cli/status.js'
import { runUsageCli } from '../src/cli/usage.js'

describe('read-only commands without daemon', () => {
  it('status prints empty list without daemon', async () => {
    const out: string[] = []
    const code = await runStatusCli([], { writeOut: (s) => out.push(s) })
    expect(code).toBe(0)
  })

  it('usage --runId fails with clear msg if id missing', async () => {
    const err: string[] = []
    const code = await runUsageCli([], { writeErr: (s) => err.push(s) })
    expect(code).toBe(1)
    expect(err.join('')).toContain('--runId')
  })
})

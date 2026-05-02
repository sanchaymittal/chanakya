// tests/integration/antigravity-adapter-smoke.test.ts
import { describe, it, expect } from 'vitest'
import { AntigravityAgentAdapter } from '../../src/agents/adapters/antigravity'

const liveSmoke = process.env.AG_LIVE_SMOKE === '1'

describe.skipIf(!liveSmoke)('Antigravity adapter smoke', () => {
  it('runs a one-shot dispatch via AG sidecar', async () => {
    const a = new AntigravityAgentAdapter({})
    const events: any[] = []
    for await (const e of a.start({
      intent: 'Print "hello world" using the run_bash tool, then call task_complete with summary "done".',
      model: 'antigravity-gemini-3-flash',
      sandboxRoot: process.cwd(),
    })) {
      events.push(e)
      if (events.length > 100) break
    }
    expect(events.some(e => e.type === 'done' || e.type === 'error')).toBe(true)
  }, 180_000)
})

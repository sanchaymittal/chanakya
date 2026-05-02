import { describe, it, expect } from 'vitest'
import { CodexAgentAdapter } from '../../src/agents/adapters/codex'

const LIVE = process.env.CODEX_LIVE_SMOKE === '1'

describe.skipIf(!LIVE)('CodexAgentAdapter — live smoke (CODEX_LIVE_SMOKE=1)', () => {
  it('completes a trivial intent against the real codex CLI', async () => {
    const adapter = new CodexAgentAdapter({
      // Uses ~/.codex/auth.json via codex CLI; no explicit apiKey needed when authed.
      sandboxMode: 'read-only',
      approvalPolicy: 'never',
    })

    const events: any[] = []
    for await (const evt of adapter.start({
      intent: 'Print the string "chanakya-codex-smoke" and exit.',
      model: 'gpt-4o', // CI-allow-literal — cheapest model for smoke
      sandboxRoot: process.cwd(),
    })) {
      events.push(evt)
      if (evt.type === 'done' || evt.type === 'error') break
    }

    expect(events.length).toBeGreaterThan(0)
    const done = events.find(e => e.type === 'done')
    const err = events.find(e => e.type === 'error')
    if (err) throw new Error(`adapter error: ${err.message}`)
    expect(done).toBeDefined()
  }, 120_000)
})

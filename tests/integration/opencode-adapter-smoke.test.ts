import { describe, it, expect } from 'vitest'
import { OpencodeAgentAdapter } from '../../src/agents/adapters/opencode'

const liveSmoke = process.env.OPENCODE_LIVE_SMOKE === '1'

/**
 * Live smoke against a real `@opencode-ai/sdk` server. Verifies:
 *   - OpencodeAgentAdapter can boot an embedded OpenCode server
 *   - The adapter yields at least one event
 *   - A 'done' event is emitted for a trivial intent
 *
 * Gated on env so CI doesn't burn quota or fail on missing API keys.
 * Run locally:
 *   OPENCODE_LIVE_SMOKE=1 OPENCODE_SERVER_PASSWORD=test ANTHROPIC_API_KEY=sk-... \
 *     npx vitest run tests/integration/opencode-adapter-smoke.test.ts
 */
describe.skipIf(!liveSmoke)('OpenCode adapter smoke (real server)', () => {
  it('boots a real opencode server and runs a one-shot dispatch', async () => {
    const adapter = new OpencodeAgentAdapter({ port: 14096 })
    const events: Array<{ type: string }> = []

    try {
      for await (const evt of adapter.start({
        intent: 'Print "hello" to stdout via the bash tool, then call task_complete.',
        model: 'anthropic/claude-haiku-4-5', // CI-allow-literal
        sandboxRoot: process.cwd(),
      })) {
        events.push(evt)
        if (events.length > 50) break
      }
    } finally {
      await (adapter as any)._shutdown().catch(() => {})
    }

    expect(events.length).toBeGreaterThan(0)
    expect(events.some(e => e.type === 'done')).toBe(true)
  }, 120_000)
})

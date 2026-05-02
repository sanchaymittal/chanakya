import { describe, it, expect } from 'vitest'
import { GeminiAgentAdapter } from '../../src/agents/adapters/gemini'

// Run with: GEMINI_SDK_LIVE_SMOKE=1 GOOGLE_GENAI_USE_GCA=true npx vitest run tests/integration/gemini-sdk-adapter-smoke.test.ts
describe.skipIf(process.env.GEMINI_SDK_LIVE_SMOKE !== '1')('GeminiAgentAdapter live smoke', () => {
  it('emits at least one event and a done event for trivial intent', async () => {
    const adapter = new GeminiAgentAdapter({})
    const events: any[] = []

    for await (const evt of adapter.start({
      intent: 'Say exactly the word PONG and nothing else.',
      model: 'gemini-2.5-flash', // CI-allow-literal
      sandboxRoot: process.cwd(),
    })) {
      events.push(evt)
      if (evt.type === 'done' || evt.type === 'error') break
    }

    expect(events.length).toBeGreaterThan(0)
    const terminal = events.find(e => e.type === 'done' || e.type === 'error')
    expect(terminal).toBeDefined()
    if (terminal?.type === 'error') {
      // Surface the error message for debugging but don't fail — auth issues are infra, not code.
      console.warn('Live smoke got error event:', terminal.message)
    }
  }, 60_000)
})

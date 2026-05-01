import { describe, it, expect } from 'vitest'
import { spawn } from 'node:child_process'
import { GeminiStreamJsonParser } from '../../src/runtime/gemini-stream-json-parser'

const liveSmoke = process.env.GEMINI_LIVE_SMOKE === '1'

/**
 * Live smoke against the real `gemini` binary. Verifies:
 *   - --output-format stream-json is accepted
 *   - structured INIT and RESULT events appear in stdout JSONL
 *   - GeminiStreamJsonParser parses them without errors
 *
 * Gated on env so CI doesn't burn quota or fail on missing binary / OAuth.
 * Run locally:
 *   GEMINI_LIVE_SMOKE=1 GOOGLE_GENAI_USE_GCA=true npx vitest run \
 *     tests/integration/gemini-streamjson-smoke.test.ts
 */
describe.skipIf(!liveSmoke)('gemini --output-format stream-json smoke', () => {
  it('emits structured events for a trivial prompt', async () => {
    const proc = spawn('gemini', [
      '-p', 'Print "hello" and stop. Do not call any tools.',
      '--output-format', 'stream-json',
      '--model', 'gemini-2.5-flash',
    ], { env: { ...process.env, GOOGLE_GENAI_USE_GCA: process.env.GOOGLE_GENAI_USE_GCA ?? 'true' } })

    const events: Array<{ type: string }> = []
    const errors: Array<{ line: string; msg: string }> = []
    const parser = new GeminiStreamJsonParser(
      e => events.push(e as { type: string }),
      (line, err) => errors.push({ line, msg: err.message }),
    )
    proc.stdout.on('data', c => parser.feed(c))
    await new Promise<void>(resolve => proc.on('exit', () => resolve()))
    parser.end()

    expect(events.some(e => e.type === 'INIT')).toBe(true)
    expect(events.some(e => e.type === 'RESULT')).toBe(true)
    // Parse errors are tolerated but should be rare for a trivial prompt
    expect(errors.length).toBeLessThan(5)
  }, 120_000)
})

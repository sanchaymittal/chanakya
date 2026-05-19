import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readTranscript, formatTranscriptText } from '../src/transcript.js'

describe('transcript rendering', () => {
  let dir: string
  const subagentId = '00000000-0000-4000-8000-000000000321'

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cnk-transcript-'))
    mkdirSync(join(dir, 'subagents'), { recursive: true })
    process.env.CNK_HOME = dir
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    delete process.env.CNK_HOME
  })

  it('keeps conversation content separate from tracking metadata', () => {
    writeFileSync(join(dir, 'subagents', `${subagentId}.jsonl`), [
      JSON.stringify({ ts: '2026-05-19T00:00:00.000Z', event: { type: 'subagent_started', agent: 'codex', model: 'gpt-5.4', cwd: '/repo', intent: 'fix it' } }),
      JSON.stringify({ ts: '2026-05-19T00:00:01.000Z', event: { type: 'user_prompt', text: 'please fix it' } }),
      JSON.stringify({ ts: '2026-05-19T00:00:02.000Z', event: { type: 'message', text: 'I changed the parser.' } }),
      JSON.stringify({ ts: '2026-05-19T00:00:03.000Z', event: { type: 'tool_call', name: 'apply_patch', callId: 'call-1' } }),
      JSON.stringify({ ts: '2026-05-19T00:00:04.000Z', event: { type: 'usage', sessionLevel: true, inputTokens: 10, outputTokens: 3, cachedTokens: 1, costUsd: 0.01, durationMs: 4000, numTurns: 1 } }),
      JSON.stringify({ ts: '2026-05-19T00:00:05.000Z', event: { type: 'done', summary: 'final summary' } }),
    ].join('\n') + '\n')

    const transcript = readTranscript(subagentId)

    expect(transcript.rows.map((row) => row.kind)).toEqual([
      'metadata',
      'user',
      'assistant',
      'tool',
      'usage',
      'terminal',
    ])

    const text = formatTranscriptText(transcript)
    expect(text).toContain('[meta] codex gpt-5.4 cwd=/repo')
    expect(text).toContain('[user] please fix it')
    expect(text).toContain('[assistant] I changed the parser.')
    expect(text).toContain('[usage] in=10 out=3 cached=1 cost=$0.0100 turns=1 duration=4000ms')
    expect(text).toContain('[done] final summary')
  })
})

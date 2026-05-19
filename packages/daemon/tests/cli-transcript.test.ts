import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runTranscriptCli } from '../src/cli/transcript.js'

describe('cnk transcript CLI', () => {
  let dir: string
  const subagentId = '00000000-0000-4000-8000-000000000654'

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cnk-transcript-cli-'))
    mkdirSync(join(dir, 'subagents'), { recursive: true })
    process.env.CNK_HOME = dir
    writeFileSync(join(dir, 'subagents', `${subagentId}.jsonl`), [
      JSON.stringify({ ts: '2026-05-19T00:00:00.000Z', event: { type: 'subagent_started', agent: 'codex', cwd: '/repo' } }),
      JSON.stringify({ ts: '2026-05-19T00:00:01.000Z', event: { type: 'message', text: 'streamed answer' } }),
      JSON.stringify({ ts: '2026-05-19T00:00:02.000Z', event: { type: 'done', summary: 'final answer' } }),
    ].join('\n') + '\n')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    delete process.env.CNK_HOME
  })

  it('prints a text transcript', async () => {
    const out: string[] = []
    const code = await runTranscriptCli([subagentId], { writeOut: (s) => out.push(s), writeErr: () => {} })

    expect(code).toBe(0)
    expect(out.join('')).toContain('[assistant] streamed answer')
    expect(out.join('')).toContain('[done] final answer')
  })

  it('prints JSON with rows when --json is passed', async () => {
    const out: string[] = []
    const code = await runTranscriptCli([subagentId, '--json'], { writeOut: (s) => out.push(s), writeErr: () => {} })

    expect(code).toBe(0)
    const parsed = JSON.parse(out.join(''))
    expect(parsed.subagentId).toBe(subagentId)
    expect(parsed.rows[1]).toMatchObject({ kind: 'assistant', text: 'streamed answer' })
  })
})

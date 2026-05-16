/**
 * Important — cnk tail must stop on legacy JSONL terminal types
 * (done/error/agent_init_failed inside {id, ts, event: {type}}). Previously
 * checked only top-level type === 'dev.cnk.subagent.terminal.v1' which the
 * subagent-store never emits.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { tailFile } from '../src/cli/tail.js'
import { subagentsDir } from '../src/runtime/state-paths.js'

let home: string
let prev: string | undefined

beforeEach(() => {
  home = path.join(tmpdir(), `cnk-tail-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  prev = process.env.CNK_HOME
  process.env.CNK_HOME = home
  fs.mkdirSync(path.join(home, 'subagents'), { recursive: true })
})
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
  if (prev) process.env.CNK_HOME = prev
  else delete process.env.CNK_HOME
})

describe('tail terminal-type detection', () => {
  it('emits legacy {id,ts,event:{type:done}} events', async () => {
    const id = '11111111-1111-4111-8111-111111111111'
    const file = path.join(subagentsDir(), `${id}.jsonl`)
    fs.writeFileSync(file, '')
    const seen: any[] = []
    const stop = tailFile(id, (e) => seen.push(e))
    fs.appendFileSync(file, JSON.stringify({ id: 1, ts: 't', event: { type: 'subagent_started' } }) + '\n')
    fs.appendFileSync(file, JSON.stringify({ id: 2, ts: 't', event: { type: 'done', cost: 0 } }) + '\n')
    await new Promise((r) => setTimeout(r, 250))
    stop()
    const types = seen.map((e: any) => e.event?.type)
    expect(types).toContain('subagent_started')
    expect(types).toContain('done')
  })
})

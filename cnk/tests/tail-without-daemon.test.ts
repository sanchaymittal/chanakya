import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const home = path.join(tmpdir(), `cnk-tail-${Date.now()}`)
let prev: string | undefined
beforeEach(() => { prev = process.env.CNK_HOME; process.env.CNK_HOME = home; fs.mkdirSync(path.join(home, 'subagents'), { recursive: true }) })
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME })

describe('tail without daemon', () => {
  it('streams JSONL appended after start', async () => {
    const file = path.join(home, 'subagents', 'AAA.jsonl')
    fs.writeFileSync(file, JSON.stringify({ id: 1 }) + '\n')
    const { tailFile } = await import('../src/cli/tail.js')
    const events: unknown[] = []
    const stop = tailFile('AAA', (evt) => { events.push(evt); if (events.length === 2) stop() })
    await new Promise((r) => setTimeout(r, 50))
    fs.appendFileSync(file, JSON.stringify({ id: 2 }) + '\n')
    await new Promise((r) => setTimeout(r, 200))
    expect(events.map((e: any) => e.id)).toEqual([1, 2])
  })
})

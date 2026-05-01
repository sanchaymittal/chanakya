import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

function run(args: string): { stdout: string; stderr: string; code: number } {
  try {
    const stdout = execSync(`npx tsx src/cli/index.ts ${args}`, {
      stdio: ['pipe', 'pipe', 'pipe'],
    }).toString()
    return { stdout, stderr: '', code: 0 }
  } catch (e: any) {
    return {
      stdout: (e.stdout ?? '').toString(),
      stderr: (e.stderr ?? '').toString(),
      code: e.status ?? 1,
    }
  }
}

function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;]*m/g, '')
}

describe('chanakya observe', () => {
  it('--help lists --endpoint, --events-dir, --since, --quiet', () => {
    const { stdout, code } = run('observe --help')
    expect(code).toBe(0)
    expect(stdout).toMatch(/--endpoint/)
    expect(stdout).toMatch(/--events-dir/)
    expect(stdout).toMatch(/--since/)
    expect(stdout).toMatch(/--quiet/)
  })

  it('--help lists --notify', () => {
    const { stdout, code } = run('observe --help')
    expect(code).toBe(0)
    expect(stdout).toMatch(/--notify/)
  })
})

describe('cascade detection', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'observe-test-'))
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('emits CASCADE log line on 2nd agent_started event', async () => {
    const runId = 'test-cascade-run-001'
    const eventsFile = path.join(tmpDir, `${runId}.jsonl`)

    const now = new Date()
    const ts1 = new Date(now.getTime() - 60_000).toISOString()
    const ts2 = now.toISOString()

    const events = [
      JSON.stringify({ runId, type: 'agent_started', payload: { agent: 'gemini' }, ts: ts1 }),
      JSON.stringify({ runId, type: 'tool_call', payload: { tool: 'read_file' }, ts: ts1, taskId: 'task-1' }),
      JSON.stringify({ runId, type: 'agent_started', payload: { agent: 'claude' }, ts: ts2 }),
    ]

    fs.writeFileSync(eventsFile, events.join('\n') + '\n')

    const captured: string[] = []
    const origWrite = process.stdout.write.bind(process.stdout)
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const str = typeof chunk === 'string' ? chunk : chunk.toString()
      if (str.includes('CASCADE')) {
        captured.push(stripAnsi(str))
      }
      return origWrite(chunk)
    }) as typeof process.stdout.write

    try {
      const { observeCommand } = await import('../../src/cli/commands/observe')

      await observeCommand({
        eventsDir: tmpDir,
        quiet: true,
        notify: false,
      })

      expect(captured.length).toBeGreaterThanOrEqual(1)
      expect(captured[0]).toMatch(/CASCADE/)
      expect(captured[0]).toMatch(/attempt#2/)
      expect(captured[0]).toMatch(/agent=claude/)
      expect(captured[0]).toMatch(/gemini/)
    } finally {
      process.stdout.write = origWrite
    }
  })

  it('does NOT emit CASCADE line when only 1 agent_started event exists', async () => {
    const runId = 'test-no-cascade-run-002'
    const eventsFile = path.join(tmpDir, `${runId}.jsonl`)

    const ts = new Date().toISOString()
    const events = [
      JSON.stringify({ runId, type: 'agent_started', payload: { agent: 'gemini' }, ts }),
      JSON.stringify({ runId, type: 'tool_call', payload: { tool: 'write_file' }, ts, taskId: 'task-1' }),
    ]

    fs.writeFileSync(eventsFile, events.join('\n') + '\n')

    const captured: string[] = []
    const origWrite = process.stdout.write.bind(process.stdout)
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const str = typeof chunk === 'string' ? chunk : chunk.toString()
      if (str.includes('CASCADE')) {
        captured.push(stripAnsi(str))
      }
      return origWrite(chunk)
    }) as typeof process.stdout.write

    try {
      const { observeCommand } = await import('../../src/cli/commands/observe')

      await observeCommand({
        eventsDir: tmpDir,
        quiet: true,
        notify: false,
      })

      expect(captured).toHaveLength(0)
    } finally {
      process.stdout.write = origWrite
    }
  })
})

describe('agent:elapsed ticks', () => {
  it('fires every 30 seconds for active runs', async () => {
    vi.useFakeTimers()

    const intervalArgs: Array<{ fn: () => void; ms: number }> = []
    const origSetInterval = globalThis.setInterval
    globalThis.setInterval = vi.fn((fn: () => void, ms: number) => {
      intervalArgs.push({ fn, ms })
      return origSetInterval(fn, ms)
    }) as typeof globalThis.setInterval

    try {
      const { observeCommand } = await import('../../src/cli/commands/observe')

      await observeCommand({ quiet: true, notify: false })

      expect(vi.mocked(globalThis.setInterval)).toHaveBeenCalled()

      const tickCall = intervalArgs.find(a => a.ms === 30_000)
      expect(tickCall).toBeDefined()

      vi.advanceTimersByTime(30_000)

      expect(intervalArgs.length).toBeGreaterThanOrEqual(1)
    } finally {
      vi.useRealTimers()
      globalThis.setInterval = origSetInterval
    }
  })
})

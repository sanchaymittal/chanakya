import { describe, it, expect, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { GeminiAgent } from '../../src/agents/gemini-agent'
import { Sandbox } from '../../src/runtime/sandbox'
import { Session } from '../../src/runtime/session'
import { ToolRegistry } from '../../src/runtime/tool-registry'
import { readFile } from '../../src/tools/read-file'
import { writeFile } from '../../src/tools/write-file'
import type { ToolContext } from '../../src/tools/index'

// ─── Test 1: Gemini agent spawns and uses tools ────────────────────────────
// Requires gemini-cli installed. Skips gracefully if not available.

describe('Test 1: Gemini agent spawns and writes a file', () => {
  it('run completes with write_file tool call in session log', async () => {
    const g = new GeminiAgent()
    if (!(await g.available())) {
      console.log('SKIP: gemini not installed')
      return
    }

    const { RunCoordinator } = await import('../../src/coordinator/run-coordinator')
    const coordinator = new RunCoordinator()
    const output = await coordinator.execute({
      intent: "write the text 'hello from chanakya' to a file called chanakya-test-output.txt",
      agent: 'gemini',
    })

    expect(output.status).toBe('success')
    expect(output.diff).toBeTruthy()
    expect(output.diff).toContain('chanakya-test-output.txt')
  }, 90_000)
})

// ─── Test 2: Sandbox path traversal is rejected ────────────────────────────

describe('Test 2: Tools are sandboxed — path traversal rejected', () => {
  let tmpDir: string

  afterEach(() => {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('read_file with ../../etc/passwd returns an error string', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-it-'))
    const session = new Session('it-run', 'task-sandbox')
    const ctx: ToolContext = { sandboxRoot: tmpDir, session }

    const result = await readFile({ path: '../../etc/passwd' }, ctx)

    expect(result).toContain('Error')
    expect(session.isComplete()).toBe(false)
  })

  it('write_file with path traversal returns an error string', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-it2-'))
    const session = new Session('it-run2', 'task-sandbox2')
    const ctx: ToolContext = { sandboxRoot: tmpDir, session }

    const result = await writeFile({ path: '../../tmp/evil.txt', content: 'pwned' }, ctx)

    expect(result).toContain('Error')
    expect(fs.existsSync('/tmp/evil.txt')).toBe(false)
  })
})

// ─── Test 3: task_complete captures git diff ──────────────────────────────

describe('Test 3: task_complete captures git diff', () => {
  let sandbox: Sandbox | null = null

  afterEach(async () => {
    if (sandbox) { await sandbox.remove(); sandbox = null }
  })

  it('writing a file via toolset then calling task_complete produces a non-empty diff', async () => {
    sandbox = await Sandbox.create('it-run3', 'task-diff')
    const session = new Session('it-run3', 'task-diff')
    const toolset = ToolRegistry.assemble(sandbox, session)

    await toolset.execute('write_file', { path: 'hello.txt', content: 'hello from chanakya' })
    await toolset.execute('task_complete', { summary: 'wrote hello.txt' })

    const diff = await sandbox.diffSinceBase()

    expect(session.isComplete()).toBe(true)
    expect(diff).toContain('hello.txt')
    expect(diff).not.toBe('')
  })
})

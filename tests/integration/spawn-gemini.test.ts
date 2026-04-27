import { describe, it, afterEach, expect, vi } from 'vitest'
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
import { testAgentSpawnAndWrite } from './agent-spawn-helper'

// ─── Test 1: Gemini agent spawns and uses tools ────────────────────────────
// Requires gemini-cli installed. Skips gracefully if not available.

describe('Test 1: Gemini agent spawns and writes a file', () => {
  let cleanup: () => Promise<void> = async () => {} // Initialize with a no-op function

  afterEach(async () => {
    await cleanup()
  })

  it('run completes with write_file tool call in session log', async () => {
    cleanup = await testAgentSpawnAndWrite(GeminiAgent, 'gemini')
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

describe('GeminiAgent.bootstrap()', () => {
  it('writes GEMINI.md to sandboxRoot', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-test-'))
    try {
      // Mock global settings with mempalace entry
      const actualFs = await vi.importActual<typeof fs>('fs')
      vi.spyOn(fs, 'readFileSync').mockImplementation((p, enc) => {
        if (String(p).includes('.gemini/settings.json') && String(p).includes(os.homedir())) {
          return JSON.stringify({ mcpServers: { mempalace: { httpUrl: 'http://localhost:9000' } } })
        }
        return actualFs.readFileSync(p, enc)
      })
      const agent = new GeminiAgent()
      await agent.bootstrap(dir)
      const content = fs.readFileSync(path.join(dir, 'GEMINI.md'), 'utf8')
      expect(content).toContain('See CLAUDE.md.')
      expect(content).toContain('@./skills/session-handover/SKILL.md')
    } finally {
      fs.rmSync(dir, { recursive: true })
      vi.restoreAllMocks()
    }
  })

  it('throws if mempalace not in global config', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-test-'))
    try {
      vi.spyOn(fs, 'readFileSync').mockImplementation(() => {
        return JSON.stringify({ mcpServers: {} }) // no mempalace
      })
      const agent = new GeminiAgent()
      await expect(agent.bootstrap(dir)).rejects.toThrow(/mempalace MCP not configured/)
    } finally {
      fs.rmSync(dir, { recursive: true })
      vi.restoreAllMocks()
    }
  })
})

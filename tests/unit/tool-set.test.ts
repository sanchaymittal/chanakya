import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { Session } from '../../src/runtime/session'
import { Sandbox } from '../../src/runtime/sandbox'
import { ToolRegistry } from '../../src/runtime/tool-registry'

let tmpDir: string
let session: Session

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-ts-'))
  session = new Session('ts-run', 'task-1')
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('ToolSet', () => {
  it('definitions() returns all 6 tool names', () => {
    const sandbox = new Sandbox(tmpDir)
    const toolset = ToolRegistry.assemble(sandbox, session)
    const names = toolset.definitions().map(d => d.name)
    expect(names).toContain('read_file')
    expect(names).toContain('write_file')
    expect(names).toContain('run_command')
    expect(names).toContain('git_diff')
    expect(names).toContain('graphify_query')
    expect(names).toContain('task_complete')
    expect(names).toEqual(['read_file', 'write_file', 'run_command', 'git_diff', 'graphify_query', 'task_complete'])


  })

  it('execute("write_file") writes a file to the sandbox', async () => {
    const sandbox = new Sandbox(tmpDir)
    const toolset = ToolRegistry.assemble(sandbox, session)
    const result = await toolset.execute('write_file', { path: 'test.txt', content: 'hi' })
    expect(result).toBe('ok')
    expect(fs.existsSync(path.join(tmpDir, 'test.txt'))).toBe(true)
  })

  it('execute("task_complete") marks session complete', async () => {
    const sandbox = new Sandbox(tmpDir)
    const toolset = ToolRegistry.assemble(sandbox, session)
    await toolset.execute('task_complete', { summary: 'done' })
    expect(session.isComplete()).toBe(true)
  })

  it('execute with unknown tool name throws', async () => {
    const sandbox = new Sandbox(tmpDir)
    const toolset = ToolRegistry.assemble(sandbox, session)
    await expect(toolset.execute('unknown_tool', {})).rejects.toThrow('Unknown tool')
  })
})

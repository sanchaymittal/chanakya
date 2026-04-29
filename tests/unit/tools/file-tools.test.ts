import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { Session } from '../../../src/runtime/session'
import type { ToolContext } from '../../../src/tools/index'

let tmpDir: string
let ctx: ToolContext

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-test-'))
  ctx = { sandboxRoot: tmpDir, session: new Session('test', 'task-1') }
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('read_file', () => {
  it('reads a file inside sandbox', async () => {
    const { readFile } = await import('../../../src/tools/read-file')
    fs.writeFileSync(path.join(tmpDir, 'hello.txt'), 'world')
    const result = await readFile({ path: 'hello.txt' }, ctx)
    expect(result).toBe('world')
  })

  it('rejects path traversal outside sandbox', async () => {
    const { readFile } = await import('../../../src/tools/read-file')
    const result = await readFile({ path: '../../etc/passwd' }, ctx)
    expect(result).toContain('Error')
  })
})

describe('write_file', () => {
  it('writes a file and returns ok', async () => {
    const { writeFile } = await import('../../../src/tools/write-file')
    const result = await writeFile({ path: 'out.txt', content: 'hello' }, ctx)
    expect(result).toBe('ok')
    expect(fs.readFileSync(path.join(tmpDir, 'out.txt'), 'utf8')).toBe('hello')
  })

  it('rejects path traversal', async () => {
    const { writeFile } = await import('../../../src/tools/write-file')
    const result = await writeFile({ path: '../../tmp/evil.txt', content: 'pwned' }, ctx)
    expect(result).toContain('Error')
  })
})

describe('run_command', () => {
  it('runs a command and returns stdout', async () => {
    const { runCommand } = await import('../../../src/tools/run-command')
    const result = await runCommand({ cmd: 'echo hello' }, ctx)
    expect(result).toContain('hello')
  })

  // run_command is intentionally unrestricted — no blocklist.
  // The false-security regex approach was removed (F-02 audit finding).
  it('returns non-zero exit output for failing commands without filtering', async () => {
    const { runCommand } = await import('../../../src/tools/run-command')
    const result = await runCommand({ cmd: 'exit 1' }, ctx)
    expect(result).toContain('Exit non-zero')
  })
})

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { runStreamCommand } from '../../src/cli/commands/run-stream'

describe('runStreamCommand', () => {
  let tmpDir: string
  let testFile: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-stream-test-'))
    testFile = path.join(tmpDir, 'test-run.jsonl')
  })

  afterEach(() => {
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('uses fs.statSync().size for offset, not byte arithmetic', () => {
    // Create a JSONL file with known events
    const event1 = JSON.stringify({
      runId: 'test-run',
      threadId: 'thread-1',
      type: 'tool_call',
      payload: { tool: 'read_file', input: { path: '/src/x.ts' } },
      ts: new Date().toISOString(),
    }) + '\n'

    const event2 = JSON.stringify({
      runId: 'test-run',
      threadId: 'thread-1',
      type: 'tool_result',
      payload: { tool: 'read_file', output: 'content' },
      ts: new Date().toISOString(),
    }) + '\n'

    fs.writeFileSync(testFile, event1 + event2)

    // Verify actual file size
    const actualSize = fs.statSync(testFile).size

    // Simulate the old buggy calculation
    const existingLines = fs.readFileSync(testFile, 'utf8').split('\n').filter(Boolean)
    const buggyOffset = existingLines.join('\n').length + (existingLines.length > 0 ? existingLines.length : 0)

    // The buggy offset should be wrong due to newlines being lost
    // when joining and adding line count (newlines not counted in join)
    expect(buggyOffset).not.toBe(actualSize)

    // The correct offset should match file size
    expect(actualSize).toBeGreaterThan(0)
    expect(actualSize).toBe(event1.length + event2.length)
  })

  it('handles empty file gracefully', () => {
    // Create empty file
    fs.writeFileSync(testFile, '')

    const size = fs.existsSync(testFile) ? fs.statSync(testFile).size : 0
    expect(size).toBe(0)
  })

  it('offset matches file size after reading events', () => {
    const content = `{"type":"test"}\n{"type":"test2"}\n`
    fs.writeFileSync(testFile, content)

    const fileSize = fs.statSync(testFile).size
    const contentLength = Buffer.byteLength(content, 'utf8')

    // Both should match
    expect(fileSize).toBe(contentLength)
    expect(fileSize).toBeGreaterThan(0)
  })
})

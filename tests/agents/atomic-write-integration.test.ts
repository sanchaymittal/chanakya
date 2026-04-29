/**
 * Integration tests for atomicWriteJson — real filesystem.
 *
 * These are kept in a separate file so no vi.mock('fs/promises') leaks in and
 * the real OS rename semantics are exercised.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { atomicWriteJson } from '../../src/agents/atomic-write'

describe('atomicWriteJson — integration (real fs)', () => {
  let tmpDir: string

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'atomic-write-test-'))
  })

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  it('writes JSON to the target path', async () => {
    const target = path.join(tmpDir, 'out.json')
    await atomicWriteJson(target, { hello: 'world' })
    const raw = await fs.readFile(target, 'utf-8')
    expect(JSON.parse(raw)).toEqual({ hello: 'world' })
  })

  it('does not leave a .tmp file after a successful write', async () => {
    const target = path.join(tmpDir, 'out.json')
    await atomicWriteJson(target, { x: 1 })
    await expect(fs.access(`${target}.tmp`)).rejects.toThrow()
  })

  it('creates parent directories if they do not exist', async () => {
    const target = path.join(tmpDir, 'nested', 'deep', 'out.json')
    await atomicWriteJson(target, { nested: true })
    const raw = await fs.readFile(target, 'utf-8')
    expect(JSON.parse(raw)).toEqual({ nested: true })
  })
})

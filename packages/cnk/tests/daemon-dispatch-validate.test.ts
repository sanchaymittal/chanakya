/**
 * C2 — daemon-side dispatch handler enforces validateDispatchInput.
 * Without this, CLI/UDS callers bypass the trust-boundary checks (256KB cap,
 * path-traversal, mode allowlists) that PR #389 race-28 introduced for the
 * MCP shim path. Defense-in-depth: MCP shim still validates early; daemon
 * is the canonical boundary.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { HANDLERS } from '../src/daemon/handlers.js'

let home: string
let prevHome: string | undefined

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'cnk-c2-'))
  prevHome = process.env.CNK_HOME
  process.env.CNK_HOME = home
})

afterEach(() => {
  if (prevHome === undefined) delete process.env.CNK_HOME
  else process.env.CNK_HOME = prevHome
  rmSync(home, { recursive: true, force: true })
})

describe('daemon dispatch handler validates trust boundary', () => {
  it('rejects relative cwd', async () => {
    await expect(
      HANDLERS.dispatch({ intent: 'x', agent: 'mock', cwd: 'rel/path' }),
    ).rejects.toThrow(/cwd/)
  })

  it('rejects path-traversal cwd', async () => {
    await expect(
      HANDLERS.dispatch({ intent: 'x', agent: 'mock', cwd: '/abs/../../etc' }),
    ).rejects.toThrow(/cwd/)
  })

  it('rejects intent over 256KB', async () => {
    await expect(
      HANDLERS.dispatch({ intent: 'x'.repeat(262145), agent: 'mock' }),
    ).rejects.toThrow(/intent/)
  })

  it('rejects empty intent', async () => {
    await expect(
      HANDLERS.dispatch({ intent: '', agent: 'mock' }),
    ).rejects.toThrow(/intent/)
  })

  it('rejects unknown permissionMode', async () => {
    await expect(
      HANDLERS.dispatch({ intent: 'x', agent: 'mock', permissionMode: 'evil' }),
    ).rejects.toThrow(/permissionMode/)
  })

  it('rejects unknown sandboxMode', async () => {
    await expect(
      HANDLERS.dispatch({ intent: 'x', agent: 'mock', sandboxMode: 'evil' }),
    ).rejects.toThrow(/sandboxMode/)
  })

  it('rejects unknown agent', async () => {
    await expect(
      HANDLERS.dispatch({ intent: 'x', agent: 'not-real' }),
    ).rejects.toThrow(/agent/)
  })

  it('rejects missing notify[]', async () => {
    await expect(
      HANDLERS.dispatch({ intent: 'x', agent: 'mock' }),
    ).rejects.toThrow(/notify\[\] required/)
  })

  it('rejects empty notify: []', async () => {
    await expect(
      HANDLERS.dispatch({ intent: 'x', agent: 'mock', notify: [] }),
    ).rejects.toThrow(/notify\[\] required/)
  })
})

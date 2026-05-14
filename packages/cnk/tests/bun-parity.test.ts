// packages/cnk/tests/bun-parity.test.ts
// Verify Bun/Node cross-runtime parity for primitives used by JSONL stores.
import { test, expect } from 'vitest'
import { execSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('Bun fdatasync parity smoke', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cnk-bun-fsync-'))
  try {
    const out = execSync(
      `bun --bun -e "const fs=require('fs'); const fd=fs.openSync('${dir}/smoke','a'); fs.writeSync(fd, 'x'); fs.fdatasyncSync(fd); fs.closeSync(fd); console.log('ok')"`,
      { encoding: 'utf8' },
    )
    expect(out.trim()).toBe('ok')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Node atomic mkdir parity (cross-runtime semantics)', async () => {
  const { mkdir } = await import('node:fs/promises')
  const dir = mkdtempSync(join(tmpdir(), 'cnk-mkdir-parity-'))
  try {
    const target = join(dir, 'atomic-test')
    await mkdir(target, { recursive: false })
    await expect(mkdir(target, { recursive: false })).rejects.toMatchObject({ code: 'EEXIST' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('AppendLog file mode 0o600 round-trip under test runtime', async () => {
  const { mkdtemp, rm, stat } = await import('node:fs/promises')
  const { AppendLog } = await import('../src/event-protocol/jsonl-store')
  const dir = await mkdtemp(join(tmpdir(), 'cnk-al-mode-'))
  try {
    const log = new AppendLog(join(dir, 'test.jsonl'))
    await log.appendAndSync({ v: 1, op: 'parity-check' })
    const s = await stat(join(dir, 'test.jsonl'))
    expect(s.mode & 0o777).toBe(0o600)
    await log.close()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runVerify } from '../../src/bench/verify.js'

const packageRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)))

describe('runVerify', () => {
  let taskDir: string
  let workspace: string

  beforeEach(() => {
    taskDir = mkdtempSync(join(tmpdir(), 'cnk-verify-task-'))
    workspace = mkdtempSync(join(tmpdir(), 'cnk-verify-workspace-'))
    writeFileSync(
      join(taskDir, 'verify.sh'),
      '#!/usr/bin/env bash\nif [[ -f "${CNK_BENCH_WORKSPACE}/ok.txt" ]]; then exit 0; fi\nexit 1\n',
    )
    chmodSync(join(taskDir, 'verify.sh'), 0o755)
  })

  afterEach(() => {
    rmSync(taskDir, { recursive: true, force: true })
    rmSync(workspace, { recursive: true, force: true })
  })

  it('reports solved when verify.sh exits 0', () => {
    writeFileSync(join(workspace, 'ok.txt'), 'ok')
    expect(runVerify({ taskDir, cwd: workspace, timeoutMs: 1000 })).toEqual({
      solved: true,
      exitCode: 0,
      timedOut: false,
    })
  })

  it('reports unsolved when verify.sh exits non-zero', () => {
    expect(runVerify({ taskDir, cwd: workspace, timeoutMs: 1000 })).toEqual({
      solved: false,
      exitCode: 1,
      timedOut: false,
    })
  })
})

describe('edit-localized-file-write verify.sh', () => {
  const realTaskDir = join(packageRoot, 'bench', 'tasks', 'edit-localized-file-write')
  let workspace: string

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'cnk-verify-elfv-'))
  })

  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true })
  })

  it('accepts exact expected content', () => {
    writeFileSync(join(workspace, 'out.txt'), 'hello cnk bench edit-localized-file-write')
    expect(runVerify({ taskDir: realTaskDir, cwd: workspace, timeoutMs: 5000 })).toEqual({
      solved: true,
      exitCode: 0,
      timedOut: false,
    })
  })

  it('rejects trailing newline', () => {
    writeFileSync(join(workspace, 'out.txt'), 'hello cnk bench edit-localized-file-write\n')
    expect(runVerify({ taskDir: realTaskDir, cwd: workspace, timeoutMs: 5000 })).toEqual({
      solved: false,
      exitCode: 1,
      timedOut: false,
    })
  })

  it('rejects missing file', () => {
    expect(runVerify({ taskDir: realTaskDir, cwd: workspace, timeoutMs: 5000 })).toEqual({
      solved: false,
      exitCode: 1,
      timedOut: false,
    })
  })
})

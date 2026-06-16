import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BUILTIN_ADAPTER_MODEL_CATALOG } from '@sanchaymittal/cnk-adapters'
import { runCatalogCli } from '../src/cli/catalog.js'

let dir: string
let out: string
let stdout: string
let stderr: string

function opts(extra: Record<string, unknown> = {}) {
  return {
    writeOut: (s: string) => { stdout += s },
    writeErr: (s: string) => { stderr += s },
    builtin: BUILTIN_ADAPTER_MODEL_CATALOG,
    defaultOutPath: out,
    ...extra,
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cnk-catalog-'))
  out = join(dir, 'catalog-data.ts')
  stdout = ''
  stderr = ''
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('cnk catalog CLI', () => {
  it('show mode prints the current catalog as valid JSON', async () => {
    const code = await runCatalogCli([], opts())
    expect(code).toBe(0)
    const parsed = JSON.parse(stdout)
    expect(Object.keys(parsed)).toContain('opencode')
    expect(parsed.codex.defaultModel).toBe(BUILTIN_ADAPTER_MODEL_CATALOG.codex.defaultModel)
  })

  it('--help prints usage and exits 0', async () => {
    const code = await runCatalogCli(['--help'], opts())
    expect(code).toBe(0)
    expect(stdout).toContain('usage: cnk catalog')
  })

  it('writes a patch-merged module to the default out path', async () => {
    const patch = JSON.stringify({ qwen: { defaultModel: 'qwen3-coder-plus' } })
    const code = await runCatalogCli(['--set', patch], opts())
    expect(code).toBe(0)
    expect(stdout).toContain('updated adapters: qwen')
    const written = readFileSync(out, 'utf8')
    expect(written).toContain('export const BUILTIN_ADAPTER_MODEL_CATALOG')
    expect(written).toContain("qwen: {")
  })

  it('honors an explicit --out path', async () => {
    const other = join(dir, 'explicit.ts')
    const patch = JSON.stringify({ codex: { defaultModel: 'gpt-5' } })
    const code = await runCatalogCli(['--set', patch, '--out', other], opts())
    expect(code).toBe(0)
    expect(readFileSync(other, 'utf8')).toContain("defaultModel: 'gpt-5'")
  })

  it('reads the patch from stdin with --set -', async () => {
    const patch = JSON.stringify({ codex: { defaultModel: 'gpt-5' } })
    const code = await runCatalogCli(['--set', '-'], opts({ readStdin: async () => patch }))
    expect(code).toBe(0)
    expect(readFileSync(out, 'utf8')).toContain("defaultModel: 'gpt-5'")
  })

  it('exits 2 on invalid JSON', async () => {
    const code = await runCatalogCli(['--set', '{not json'], opts())
    expect(code).toBe(2)
    expect(stderr).toContain('invalid JSON')
  })

  it('exits 2 on an unknown adapter', async () => {
    const code = await runCatalogCli(['--set', '{"nope":{"defaultModel":"x"}}'], opts())
    expect(code).toBe(2)
    expect(stderr).toContain('unknown adapter')
  })

  it('exits 2 when the merged defaultModel is not in its models list', async () => {
    const patch = JSON.stringify({ opencode: { defaultModel: 'ghost', models: [{ id: 'real', effort: 'low' }] } })
    const code = await runCatalogCli(['--set', patch], opts())
    expect(code).toBe(2)
    expect(stderr).toContain('not loadable')
  })

  it('exits 2 on empty stdin', async () => {
    const code = await runCatalogCli(['--set', '-'], opts({ readStdin: async () => '   ' }))
    expect(code).toBe(2)
    expect(stderr).toContain('no patch JSON on stdin')
  })
})

/**
 * Top-level CLI smoke test.
 *
 * Boots the *built* `dist/cli/index.js` binary in a freshly-`git init`-ed temp
 * directory and asserts the user-visible health properties: --help, --version,
 * `list --json`, `status` on an empty repo, and graceful failure on bogus
 * run-ids for replay/tokens/quality.
 *
 * Skips itself if `dist/cli/index.js` is missing — `npm test` is expected to
 * be preceded by `npm run build` (the project's CI runs `prepublishOnly` =
 * build && test). Running `npx vitest run tests/integration/cli-smoke.test.ts`
 * in isolation requires `npm run build` first.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const REPO_ROOT = path.resolve(__dirname, '..', '..')
const BIN = path.join(REPO_ROOT, 'dist', 'cli', 'index.js')
const HAVE_BIN = fs.existsSync(BIN)

let tmpRepo: string

function runBin(args: string[], opts: { cwd?: string } = {}): { stdout: string; stderr: string; code: number } {
  try {
    const stdout = execFileSync('node', [BIN, ...args], {
      cwd: opts.cwd ?? tmpRepo,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, FORCE_COLOR: '0' },
    }).toString('utf8')
    return { stdout, stderr: '', code: 0 }
  } catch (e: any) {
    return {
      stdout: (e.stdout ?? '').toString(),
      stderr: (e.stderr ?? '').toString(),
      code: e.status ?? 1,
    }
  }
}

const describeBin = HAVE_BIN ? describe : describe.skip

describeBin('chanakya CLI smoke (built binary)', () => {
  beforeAll(() => {
    tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-smoke-'))
    execFileSync('git', ['init', '-q'], { cwd: tmpRepo })
    execFileSync(
      'git',
      ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'init', '-q'],
      { cwd: tmpRepo }
    )
  })

  afterAll(() => {
    if (tmpRepo) fs.rmSync(tmpRepo, { recursive: true, force: true })
  })

  it('--help exits 0 and lists core subcommands', () => {
    const { stdout, code } = runBin(['--help'])
    expect(code).toBe(0)
    for (const cmd of ['run', 'status', 'serve', 'list', 'replay', 'tokens', 'quality']) {
      expect(stdout).toContain(cmd)
    }
  })

  it('--version exits 0 and prints a semver-shaped string', () => {
    const { stdout, code } = runBin(['--version'])
    expect(code).toBe(0)
    expect(stdout.trim()).toMatch(/^\d+\.\d+\.\d+/)
  })

  it('list --json exits 0 and stdout parses to a non-empty array', () => {
    const { stdout, code } = runBin(['list', '--json'])
    expect(code).toBe(0)
    const parsed = JSON.parse(stdout)
    expect(Array.isArray(parsed)).toBe(true)
    expect(parsed.length).toBeGreaterThan(0)
    // Each row should have agent + model + effort fields per src/agents/list.ts
    for (const row of parsed.slice(0, 3)) {
      expect(typeof row.agent).toBe('string')
      expect(typeof row.model).toBe('string')
      expect(typeof row.effort).toBe('string')
    }
  })

  it('status (no runs) exits 0 and prints "No runs found"', () => {
    const { stdout, code } = runBin(['status'])
    expect(code).toBe(0)
    expect(stdout).toMatch(/No runs found/)
  })

  it('replay <bogus-uuid> exits 0 with "No events found"', () => {
    const { stdout, code } = runBin(['replay', '00000000-0000-0000-0000-000000000000'])
    expect(code).toBe(0)
    expect(stdout).toMatch(/No events found/)
  })

  it('tokens <bogus-uuid> exits 1 with "Run not found"', () => {
    const { stderr, code } = runBin(['tokens', '00000000-0000-0000-0000-000000000000'])
    expect(code).toBe(1)
    expect(stderr).toMatch(/Run not found/)
  })

  it('quality <bogus-uuid> exits 1 with "Run not found"', () => {
    const { stderr, code } = runBin(['quality', '00000000-0000-0000-0000-000000000000'])
    expect(code).toBe(1)
    expect(stderr).toMatch(/Run not found/)
  })
})

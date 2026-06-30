import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'

export function adapterPrereq(adapter) {
  const home = homedir()
  switch (adapter) {
    case 'mock':
      return { ok: true, note: 'synthetic mock adapter' }
    case 'claude-code':
      return {
        ok: hasCommand('claude') && existsSync(path.join(home, '.claude')),
        note: 'requires `claude` on PATH and an authenticated ~/.claude session',
      }
    case 'gemini':
      return {
        ok: hasCommand('gemini') && (existsSync(path.join(home, '.gemini')) || Boolean(process.env.GEMINI_API_KEY)),
        note: 'requires `gemini` on PATH and ~/.gemini or GEMINI_API_KEY',
      }
    case 'codex':
      return {
        ok:
          existsSync(path.join(home, '.codex', 'auth.json')) ||
          existsSync(path.join(home, '.codex', 'config.toml')) ||
          Boolean(process.env.OPENAI_API_KEY),
        note: 'requires ~/.codex/auth.json, ~/.codex/config.toml, or OPENAI_API_KEY',
      }
    case 'antigravity':
      return {
        ok: hasCommand('agy'),
        note: 'requires the official `agy` CLI on PATH and an authenticated Antigravity session',
      }
    default:
      return { ok: false, note: 'unknown adapter' }
  }
}

export function hasCommand(command) {
  const result = spawnSync('sh', ['-lc', `command -v ${command}`], {
    stdio: 'ignore',
  })
  return result.status === 0
}

export function createWorkspace() {
  const root = mkdtempSync(path.join(tmpdir(), 'cnk-autonomous-smoke-'))
  spawnSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' })
  spawnSync('git', ['config', 'user.email', 'smoke@cnk.local'], { cwd: root, stdio: 'ignore' })
  spawnSync('git', ['config', 'user.name', 'cnk-smoke'], { cwd: root, stdio: 'ignore' })
  spawnSync('git', ['commit', '--allow-empty', '-m', 'init', '-q'], { cwd: root, stdio: 'ignore' })
  return root
}

export function runCnk({ cnkBin, agent, effort, cwd, intent }) {
  return spawnSync(
    cnkBin,
    ['run', '--agent', agent, '--effort', effort, '--cwd', cwd, '--format', 'json', intent],
    {
      cwd,
      encoding: 'utf8',
      timeout: 20 * 60 * 1000,
    },
  )
}

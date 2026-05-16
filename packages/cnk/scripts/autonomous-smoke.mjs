#!/usr/bin/env node

import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'

const COMPLEXITIES = ['low', 'high', 'xhigh']
const ROUTES = {
  low: ['gemini'],
  medium: ['gemini'],
  high: ['antigravity', 'codex', 'gemini'],
  xhigh: ['antigravity', 'codex', 'gemini'],
  max: ['antigravity', 'codex'],
}

async function loadCatalogHelpers() {
  try {
    const mod = await import(new URL('../dist/adapters/catalog.js', import.meta.url))
    return {
      resolveModelForEffort: mod.resolveModelForEffort,
    }
  } catch {
    return {
      resolveModelForEffort: () => undefined,
    }
  }
}

function parseArgs(argv) {
  const flags = new Map()
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (!arg.startsWith('--')) continue
    const key = arg.slice(2)
    const next = argv[i + 1]
    if (!next || next.startsWith('--')) flags.set(key, '1')
    else {
      flags.set(key, next)
      i += 1
    }
  }
  return {
    cnkBin: flags.get('cnk-bin') ?? process.env.CNK_BIN ?? 'cnk',
    complexities: (flags.get('complexities') ?? COMPLEXITIES.join(','))
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  }
}

function adapterPrereq(adapter) {
  const home = homedir()
  switch (adapter) {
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
        ok: existsSync(path.join(home, '.antigravity')),
        note: 'requires ~/.antigravity and a discoverable Antigravity sidecar',
      }
    default:
      return { ok: false, note: 'unknown adapter' }
  }
}

function hasCommand(command) {
  const result = spawnSync('sh', ['-lc', `command -v ${command}`], {
    stdio: 'ignore',
  })
  return result.status === 0
}

function createWorkspace() {
  const root = mkdtempSync(path.join(tmpdir(), 'cnk-autonomous-smoke-'))
  spawnSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' })
  spawnSync('git', ['config', 'user.email', 'smoke@cnk.local'], { cwd: root, stdio: 'ignore' })
  spawnSync('git', ['config', 'user.name', 'cnk-smoke'], { cwd: root, stdio: 'ignore' })
  spawnSync('git', ['commit', '--allow-empty', '-m', 'init', '-q'], { cwd: root, stdio: 'ignore' })
  return root
}

function runCnk({ cnkBin, agent, effort, cwd, intent }) {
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

function verifyOutputFile(filePath, expected) {
  if (!existsSync(filePath)) {
    return { ok: false, reason: `expected output file missing: ${filePath}` }
  }
  const content = readFileSync(filePath, 'utf8')
  if (content !== expected) {
    return { ok: false, reason: `unexpected file content: ${JSON.stringify(content)}` }
  }
  return { ok: true }
}

async function main() {
  const { cnkBin, complexities } = parseArgs(process.argv.slice(2))
  const { resolveModelForEffort } = await loadCatalogHelpers()
  const workspace = createWorkspace()
  const results = []

  try {
    for (const complexity of complexities) {
      const route = ROUTES[complexity]
      if (!route) {
        results.push({
          complexity,
          ok: false,
          issue: `unknown complexity: ${complexity}`,
        })
        continue
      }

      const outputFile = path.join(workspace, `smoke-${complexity}.txt`)
      const expectedText = `hello cnk autonomous ${complexity}`
      const intent =
        `Write the exact text '${expectedText}' (no quotes, no trailing newline) ` +
        `to the absolute path ${outputFile}. Verify by reading it back. ` +
        'Do not modify any other files. Do not commit. Do not create a PR.'

      let success = null
      const attempts = []

      for (const adapter of route) {
        const prereq = adapterPrereq(adapter)
        const expectedModel = resolveModelForEffort(adapter, complexity)
        if (!prereq.ok) {
          attempts.push({
            adapter,
            effort: complexity,
            expectedModel,
            ok: false,
            issue: `preflight failed: ${prereq.note}`,
          })
          continue
        }

        const run = runCnk({
          cnkBin,
          agent: adapter,
          effort: complexity,
          cwd: workspace,
          intent,
        })

        const stdout = (run.stdout ?? '').trim()
        const stderr = (run.stderr ?? '').trim()
        let envelope = null
        let burn = null
        if (stdout) {
          try {
            envelope = JSON.parse(stdout)
            burn = envelope?.data?.burn ?? null
          } catch {
            // keep raw stdout
          }
        }

        if (run.status === 0) {
          const verification = verifyOutputFile(outputFile, expectedText)
          if (verification.ok) {
            success = {
              adapter,
              effort: complexity,
              expectedModel,
              ok: true,
              summary: envelope?.data?.summary ?? stdout,
              burn,
            }
            attempts.push(success)
            break
          }

          attempts.push({
            adapter,
            effort: complexity,
            expectedModel,
            ok: false,
            issue: verification.reason,
            burn,
          })
          continue
        }

        attempts.push({
          adapter,
          effort: complexity,
          expectedModel,
          ok: false,
          issue: stderr || stdout || `cnk exited with status ${run.status}`,
          burn,
        })
      }

      results.push({
        complexity,
        route,
        ok: Boolean(success),
        winner: success,
        attempts,
      })
    }
  } finally {
    rmSync(workspace, { recursive: true, force: true })
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    cnkBin,
    routes: ROUTES,
    results,
  }

  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)

  const failed = results.some((result) => !result.ok)
  process.exit(failed ? 1 : 0)
}

await main()

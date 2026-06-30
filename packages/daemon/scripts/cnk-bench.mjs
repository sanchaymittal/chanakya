#!/usr/bin/env node

// Requires `npm run build --workspace @sanchaymittal/cnk` first; this runner
// imports compiled bench modules from dist so manual smoke runs match package use.
import { cpSync, existsSync, readdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { resolveModelForEffort, SUPPORTED_ADAPTERS } from '@sanchaymittal/cnk-adapters'
import { deriveBilling } from '../dist/bench/billing.js'
import { renderIntent } from '../dist/bench/intent.js'
import { defaultRoutingTablePath, writeBenchOutputs } from '../dist/bench/output.js'
import { aggregateRoutingTable } from '../dist/bench/score.js'
import { loadTasks } from '../dist/bench/task-loader.js'
import { runVerify } from '../dist/bench/verify.js'
import { adapterPrereq, createWorkspace, runCnk } from './lib/cnk-exec.mjs'

const packageRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const DEFAULT_EFFORTS = ['low', 'high']

function parseList(value) {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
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

  const n = Number.parseInt(flags.get('n') ?? '1', 10)
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error('--n must be a positive integer')
  }

  return {
    cnkBin: flags.get('cnk-bin') ?? process.env.CNK_BIN ?? 'cnk',
    tasksDir: path.resolve(flags.get('tasks-dir') ?? flags.get('tasks') ?? path.join(packageRoot, 'bench', 'tasks')),
    adapters: flags.has('adapters') ? parseList(flags.get('adapters')) : null,
    efforts: parseList(flags.get('efforts') ?? DEFAULT_EFFORTS.join(',')),
    classes: flags.has('classes') ? new Set(parseList(flags.get('classes'))) : null,
    n,
    out: flags.has('out-dir') ? undefined : path.resolve(flags.get('out') ?? defaultRoutingTablePath()),
    outDir: flags.has('out-dir') ? path.resolve(flags.get('out-dir')) : undefined,
  }
}

function availableDefaultAdapters() {
  return SUPPORTED_ADAPTERS.filter((adapter) => adapterPrereq(adapter).ok)
}

function copyTaskFixtures(taskDir, workspace) {
  const fixturesDir = path.join(taskDir, 'fixtures')
  if (!existsSync(fixturesDir)) return
  for (const entry of readdirSync(fixturesDir, { withFileTypes: true })) {
    cpSync(path.join(fixturesDir, entry.name), path.join(workspace, entry.name), {
      recursive: true,
      force: true,
    })
  }
}

function parseEnvelope(stdout) {
  const trimmed = (stdout ?? '').trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    return null
  }
}

function optionalNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function normalizeBurn(envelope, fallbackWallMs) {
  const burn = envelope?.data?.burn
  const costActualUsd =
    optionalNumber(burn?.costActual?.total) ??
    optionalNumber(burn?.costUsd) ??
    0
  const costNormalizedUsd =
    optionalNumber(burn?.costNormalized?.total) ??
    costActualUsd
  return {
    wallMs: optionalNumber(burn?.wallMs) ?? fallbackWallMs,
    ...(optionalNumber(burn?.inputTokens) !== undefined ? { inputTokens: burn.inputTokens } : {}),
    ...(optionalNumber(burn?.outputTokens) !== undefined ? { outputTokens: burn.outputTokens } : {}),
    costActualUsd,
    ...(typeof burn?.costActualEstimated === 'boolean' ? { costActualEstimated: burn.costActualEstimated } : {}),
    costNormalizedUsd,
  }
}

function zeroBurn() {
  return { wallMs: 0, costActualUsd: 0, costNormalizedUsd: 0 }
}

function extractCeiling(envelope) {
  // Terminal envelopes built by buildTerminalEnvelope do not expose an
  // appliedSpec or ceiling field yet; probes below return 0 in the current
  // implementation. When dispatch.ts surfaces AppliedSpec in the envelope
  // data, one of these paths will start returning a real value.
  return (
    optionalNumber(envelope?.data?.appliedSpec?.ceiling) ??
    optionalNumber(envelope?.data?.spec?.ceiling) ??
    optionalNumber(envelope?.data?.ceiling) ??
    0
  )
}

function billingSignalsForAdapter(adapter) {
  if (adapter === 'antigravity') {
    return { hasSubscriptionAuth: true, hasApiKey: false }
  }
  return { hasSubscriptionAuth: false, hasApiKey: false }
}

function modelFor(adapter, effort) {
  try {
    return resolveModelForEffort(adapter, effort)
  } catch {
    return undefined
  }
}

function issueForRun(run, verification) {
  const stdout = (run.stdout ?? '').trim()
  const stderr = (run.stderr ?? '').trim()
  if (run.error) return run.error.message
  if (run.status !== 0) return stderr || stdout || `cnk exited with status ${run.status}`
  if (verification.timedOut) return 'verify.sh timed out'
  if (!verification.solved) return `verify.sh exited with status ${verification.exitCode}`
  return null
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const allTasks = loadTasks(args.tasksDir)
  const tasks = args.classes ? allTasks.filter((task) => args.classes.has(task.class)) : allTasks
  const adapters = args.adapters ?? availableDefaultAdapters()
  const rows = []
  let harnessFailed = false

  for (const task of tasks) {
    for (const adapter of adapters) {
      for (const effort of args.efforts) {
        for (let runIndex = 0; runIndex < args.n; runIndex += 1) {
          const billing = deriveBilling({
            adapter,
            signals: billingSignalsForAdapter(adapter),
          })
          const model = modelFor(adapter, effort)
          const prereq = adapterPrereq(adapter)
          if (!prereq.ok) {
            harnessFailed = true
            rows.push({
              taskId: task.id,
              class: task.class,
              adapter,
              ...(model ? { model } : {}),
              effort,
              solved: false,
              ceiling: 0,
              burn: zeroBurn(),
              billing,
              issue: `preflight failed: ${prereq.note}`,
            })
            continue
          }

          const workspace = createWorkspace()
          try {
            copyTaskFixtures(task.dir, workspace)
            const intent = renderIntent(task.intentTemplate, {
              id: task.id,
              workspace,
            })
            const startedAt = Date.now()
            const run = runCnk({
              cnkBin: args.cnkBin,
              agent: adapter,
              effort,
              cwd: workspace,
              intent,
            })
            const fallbackWallMs = Date.now() - startedAt
            const envelope = parseEnvelope(run.stdout)
            const verification = runVerify({
              taskDir: task.dir,
              cwd: workspace,
              timeoutMs: task.timeoutMs,
            })
            const issue = issueForRun(run, verification)
            if (run.status !== 0 || run.error) harnessFailed = true

            rows.push({
              taskId: task.id,
              class: task.class,
              adapter,
              ...(model ? { model } : {}),
              effort,
              solved: run.status === 0 && verification.solved,
              ceiling: extractCeiling(envelope),
              burn: normalizeBurn(envelope, fallbackWallMs),
              billing,
              issue,
            })
          } catch (err) {
            harnessFailed = true
            rows.push({
              taskId: task.id,
              class: task.class,
              adapter,
              ...(model ? { model } : {}),
              effort,
              solved: false,
              ceiling: 0,
              burn: zeroBurn(),
              billing,
              issue: (err instanceof Error ? err.message : String(err)),
            })
          } finally {
            rmSync(workspace, { recursive: true, force: true })
          }
        }
      }
    }
  }

  const table = aggregateRoutingTable(rows, new Date())
  const json = `${JSON.stringify(table, null, 2)}\n`
  writeBenchOutputs({ rows, routingTable: table, out: args.out, outDir: args.outDir })
  process.stdout.write(json)

  process.exit(harnessFailed ? 1 : 0)
}

await main()

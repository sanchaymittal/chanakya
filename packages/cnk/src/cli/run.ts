/**
 * `cnk run` — sync wrapper around `cnk dispatch`. Blocks until terminal CE
 * envelope arrives, prints to stdout, exits with status code derived from
 * `data.terminal`. UX modeled on `gh pr view` — single-step, no temp-file
 * plumbing exposed to the caller.
 *
 * Internally manages a notify-file in $TMPDIR. Push-wakes via Node's
 * `fs.watch` (kqueue on macOS, inotify on Linux) — no polling, true
 * OS-level event-driven wake-up. The orchestrator's bash call sleeps at
 * the OS level for the full subagent run, burning ~zero CPU and zero
 * tokens until the daemon writes the file.
 *
 * `--timeout` is opt-in (no default). Without it, `cnk run` blocks
 * forever — the orch can SIGINT to cancel, or wrap in `timeout(1)` for
 * shell-level bounding. Default-no-timeout matches the zero-cost stance.
 *
 * Exit codes: 0 done, 1 error, 124 timeout, 130 cancelled (SIGINT),
 * 2 invalid input or unknown terminal.
 */
import { mkdtempSync, rmSync, watch } from 'node:fs'
import { stat, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { ulid } from 'ulid'
import { UdsClient } from '../client/uds-client.js'
import { ensureDaemonRunning } from '../client/spawn.js'
import { sockPath } from '../client/paths.js'
import { createRequire } from 'node:module'

const _require = createRequire(import.meta.url)
const pkg = _require('../../package.json') as { version: string }

export interface RunCliOptions {
  expectedVersion?: string
  writeOut?: (s: string) => void
  writeErr?: (s: string) => void
  spawnFn?: () => Promise<void>
}

export async function runRunCli(argv: string[], opts: RunCliOptions = {}): Promise<number> {
  const expected = opts.expectedVersion ?? pkg.version
  const writeOut = opts.writeOut ?? ((s) => process.stdout.write(s))
  const writeErr = opts.writeErr ?? ((s) => process.stderr.write(s))

  const flags: Record<string, string> = {}
  const positional: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      flags[a.replace(/^--/, '')] = argv[i + 1] ?? ''
      i++
    } else {
      positional.push(a)
    }
  }

  const intent = flags.intent || positional.join(' ').trim()
  const agent = flags.agent

  if (!intent || !agent) {
    writeErr(
      'usage: cnk run --agent <name> [--model <id>] [--cwd <dir>] [--timeout <ms>]\n' +
      '       [--format json|summary|text] [--permission-mode <m>] [--sandbox-mode <m>]\n' +
      '       [--parent-context-json <json>] <intent>\n' +
      '\n' +
      'Sync wrapper around dispatch — blocks until terminal, prints CE envelope on stdout.\n' +
      'OS-level push wake (fs.watch); no polling, ~zero CPU/tokens during subagent run.\n' +
      'Without --timeout, blocks forever (SIGINT to abort or wrap in shell `timeout`).\n' +
      'Exit 0 done; 1 error; 124 timeout; 130 cancelled; 2 invalid input.\n' +
      '\n' +
      'Format:\n' +
      '  json    full CE envelope JSON (default)\n' +
      '  summary just data.summary string (recommended for AI orchestrator callers)\n' +
      '  text    data.summary + trailing newline\n',
    )
    return 2
  }

  let timeoutMs: number | undefined
  if (flags.timeout) {
    const n = Number(flags.timeout)
    if (!Number.isFinite(n) || n <= 0) {
      writeErr(`invalid --timeout: ${flags.timeout}\n`)
      return 2
    }
    timeoutMs = n
  }

  const format = flags.format || 'json'
  if (format !== 'json' && format !== 'summary' && format !== 'text') {
    writeErr(`invalid --format: ${format}; expected json|summary|text\n`)
    return 2
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'cnk-run-'))
  const notifyPath = join(tempDir, `${ulid()}.ndjson`)
  const cleanup = (): void => {
    try { rmSync(tempDir, { recursive: true, force: true }) } catch { /* best-effort */ }
  }
  process.once('SIGINT', () => { cleanup(); process.exit(130) })
  process.once('SIGTERM', () => { cleanup(); process.exit(143) })

  const payload: Record<string, unknown> = {
    intent,
    agent,
    notify: [{ kind: 'file', path: notifyPath }],
  }
  if (flags.model) payload.model = flags.model
  if (flags.cwd) payload.cwd = flags.cwd
  if (flags['permission-mode']) payload.permissionMode = flags['permission-mode']
  if (flags['sandbox-mode']) payload.sandboxMode = flags['sandbox-mode']
  if (flags['parent-context-json']) {
    try { payload.parentContext = JSON.parse(flags['parent-context-json']) }
    catch (err) {
      cleanup()
      writeErr(`invalid --parent-context-json: ${err instanceof Error ? err.message : String(err)}\n`)
      return 2
    }
  }

  let envelopeStr: string
  try {
    await ensureDaemonRunning({ spawnFn: opts.spawnFn ?? defaultSpawn, expectedVersion: expected })
    const client = new UdsClient(sockPath())
    let subagentId = ''
    try {
      const dispatchResult = await client.call<{ subagentId: string }>('dispatch', payload)
      subagentId = dispatchResult.subagentId
    } finally {
      await client.close()
    }
    envelopeStr = await waitForTerminal(notifyPath, timeoutMs, subagentId)
  } catch (err) {
    cleanup()
    writeErr(`cnk run failed: ${err instanceof Error ? err.message : String(err)}\n`)
    return 1
  }

  cleanup()

  let envelope: { data?: { terminal?: string; summary?: string } }
  try {
    envelope = JSON.parse(envelopeStr.trim()) as typeof envelope
  } catch (err) {
    writeErr(`invalid CE envelope: ${err instanceof Error ? err.message : String(err)}\nraw: ${envelopeStr.slice(0, 256)}\n`)
    return 2
  }

  const terminal = envelope.data?.terminal
  const summary = envelope.data?.summary ?? ''

  if (format === 'json') writeOut(envelopeStr.trim() + '\n')
  else if (format === 'summary') writeOut(summary)
  else writeOut(summary + '\n')

  if (terminal === 'done') return 0
  if (terminal === 'error') return 1
  if (terminal === 'cancelled') return 130
  if (terminal === 'timeout') return 124
  return 2
}

/**
 * Wait for the daemon to write the CE envelope to `notifyPath`. Push wake
 * via `fs.watch` on the parent dir — no polling. Race-safe initial check
 * before installing the watcher (file may already exist on extremely fast
 * adapters or in tests).
 *
 * If `timeoutMs` is undefined, blocks forever (cancel via SIGINT). If set,
 * synthesizes a timeout CE envelope on expiry so the caller still gets
 * parseable JSON.
 */
async function waitForTerminal(
  notifyPath: string,
  timeoutMs: number | undefined,
  subagentId: string,
): Promise<string> {
  const dir = dirname(notifyPath)
  const filename = basename(notifyPath)

  const tryRead = async (): Promise<string | null> => {
    try {
      const s = await stat(notifyPath)
      if (s.size === 0) return null
      return await readFile(notifyPath, 'utf8')
    } catch {
      return null
    }
  }

  const initial = await tryRead()
  if (initial !== null) return initial

  return new Promise<string>((resolve) => {
    let resolved = false
    const finish = (val: string): void => {
      if (resolved) return
      resolved = true
      watcher.close()
      if (timer) clearTimeout(timer)
      resolve(val)
    }

    const watcher = watch(dir, (_event, name) => {
      if (name !== filename) return
      // Watcher fires on file create + each write. Read; if file is still
      // empty (write not yet flushed), ignore and wait for next event.
      void (async () => {
        const data = await tryRead()
        if (data !== null) finish(data)
      })()
    })

    let timer: NodeJS.Timeout | undefined
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        finish(JSON.stringify({
          specversion: '1.0',
          type: 'dev.cnk.subagent.terminal.v1',
          subject: subagentId,
          data: { terminal: 'timeout', summary: `cnk run timeout after ${timeoutMs}ms`, wallMs: timeoutMs },
        }))
      }, timeoutMs)
    }
  })
}

async function defaultSpawn(): Promise<void> {
  const { spawn } = await import('node:child_process')
  spawn(process.execPath, [new URL('../cli.js', import.meta.url).pathname, 'daemon', 'start', '--detach'], { detached: true, stdio: 'ignore' }).unref()
  await new Promise((r) => setTimeout(r, 250))
}

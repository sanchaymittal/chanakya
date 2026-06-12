import { mkdtempSync, rmSync, watch } from 'node:fs'
import { stat, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { ulid } from 'ulid'
import { ensureDaemonRunning, sockPath, UdsClient } from '@sanchaymittal/cnk-runtime'
import { validateDispatchInput } from '../execution/dispatch-contract.js'
import { parseSkillManifestJson } from '../harness/skills.js'
import { buildBurnSummary } from '@sanchaymittal/cnk-event'
import { selectRouteType } from '@sanchaymittal/cnk-adapters'
import { createRequire } from 'node:module'
import { formatTranscriptText, readTranscript } from '../transcript.js'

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
      'usage: cnk run --agent <name> [--model <id>] [--effort <tier>] [--cwd <dir>] [--timeout <ms>]\n' +
      '       [--format json|summary|text|transcript] [--permission-mode <m>] [--sandbox-mode <m>]\n' +
      '       [--skills-json <json-array>] [--parent-agent <name>] [--route-preference auto|relay|native]\n' +
      '       [--max-retries <number>] [--worktree-base <commit-ish>]\n' +
      '       [--parent-context-json <json>] <intent>\n' +
      '\n' +
      'Sync wrapper around dispatch — blocks until terminal, prints CE envelope on stdout.\n' +
      'OS-level push wake (fs.watch); no polling, ~zero CPU/tokens during subagent run.\n' +
      'SIGINT and --timeout cancel the daemon-side subagent (no orphan workers).\n' +
      'Without --timeout, blocks forever (SIGINT to abort or wrap in shell `timeout`).\n' +
      'Exit 0 done; 1 error; 124 timeout; 130 cancelled; 2 invalid input.\n' +
      '\n' +
      'Format:\n' +
      '  json    full CE envelope JSON (default)\n' +
      '  summary just data.summary string (recommended for AI orchestrator callers)\n' +
      '  text    data.summary + trailing newline\n' +
      '  transcript full subagent event stream rendered as readable transcript\n',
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
  if (format !== 'json' && format !== 'summary' && format !== 'text' && format !== 'transcript') {
    writeErr(`invalid --format: ${format}; expected json|summary|text|transcript\n`)
    return 2
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'cnk-run-'))
  const notifyPath = join(tempDir, `${ulid()}.ndjson`)
  const cleanup = (): void => {
    try { rmSync(tempDir, { recursive: true, force: true }) } catch { /* best-effort */ }
  }

  let payload: Record<string, unknown> = {
    intent,
    agent,
    notify: [{ kind: 'file', path: notifyPath }],
  }
  if (flags.model) payload.model = flags.model
  if (flags.effort) payload.effort = flags.effort
  if (flags.cwd) payload.cwd = flags.cwd
  if (flags['permission-mode']) payload.permissionMode = flags['permission-mode']
  if (flags['sandbox-mode']) payload.sandboxMode = flags['sandbox-mode']
  if (flags['parent-agent']) payload.parentAgent = flags['parent-agent']
  if (flags['route-preference']) payload.routePreference = flags['route-preference']
  if (flags['max-retries']) {
    const maxRetries = parseInt(flags['max-retries'], 10)
    if (isNaN(maxRetries) || maxRetries < 0) {
      cleanup()
      writeErr('--max-retries must be a non-negative integer\n')
      return 2
    }
    payload.retryPolicy = { maxRetries }
  }
  if (flags['worktree-base']) {
    payload.worktreeBase = flags['worktree-base']
  }
  if (flags['skills-json']) {
    try {
      payload.skillManifest = parseSkillManifestJson(flags['skills-json'])
    } catch (err) {
      cleanup()
      writeErr(`invalid --skills-json: ${err instanceof Error ? err.message : String(err)}\n`)
      return 2
    }
  }
  if (flags['parent-context-json']) {
    try { payload.parentContext = JSON.parse(flags['parent-context-json']) }
    catch (err) {
      cleanup()
      writeErr(`invalid --parent-context-json: ${err instanceof Error ? err.message : String(err)}\n`)
      return 2
    }
  }

  let validatedPayload: ReturnType<typeof validateDispatchInput>
  try {
    validatedPayload = validateDispatchInput(payload)
  } catch (err) {
    cleanup()
    writeErr(`invalid dispatch payload: ${err instanceof Error ? err.message : String(err)}\n`)
    return 2
  }

  let subagentId: string | null = null
  let client: UdsClient | null = null
  // Signal handlers may fire any time after install. Use mutable subagentId
  // closure so they can pick up the id once dispatch returns. Window from
  // mkdtempSync to dispatch return (~50-200ms) is bounded — Ctrl-C in that
  // window only cleanups the tempdir; daemon-side cancel is skipped because
  // there's no id to cancel against (cost: one orphan worker, runs to
  // natural terminal). Acceptable trade vs. installing handlers later
  // (race where dispatch returns and Ctrl-C fires before handler is on).
  const installSignalHandlers = (): void => {
    const handler = (exitCode: number) => async (): Promise<void> => {
      const id = subagentId
      if (id && client !== null) {
        try { await client.call('cancel', { subagentId: id }) } catch { /* daemon already terminal or unreachable */ }
      }
      cleanup()
      process.exit(exitCode)
    }
    process.once('SIGINT', () => { void handler(130)() })
    process.once('SIGTERM', () => { void handler(143)() })
  }
  installSignalHandlers()

  let envelopeStr: string
  try {
    await ensureDaemonRunning({ spawnFn: opts.spawnFn, expectedVersion: expected })
    client = new UdsClient(sockPath())
    const dispatchResult = await client.call<{ subagentId: string }>('dispatch', validatedPayload)
    subagentId = dispatchResult.subagentId
    envelopeStr = await waitForTerminal(notifyPath, timeoutMs, subagentId, client, validatedPayload)
  } catch (err) {
    if (client) { try { await client.close() } catch { /* ignore */ } }
    cleanup()
    writeErr(`cnk run failed: ${err instanceof Error ? err.message : String(err)}\n`)
    return 1
  } finally {
    if (client) { try { await client.close() } catch { /* ignore */ } }
  }

  cleanup()

  let envelope: { subject?: string; data?: { terminal?: string; summary?: string; summaryTruncated?: boolean } }
  try {
    envelope = JSON.parse(envelopeStr.trim()) as typeof envelope
  } catch (err) {
    writeErr(`invalid CE envelope: ${err instanceof Error ? err.message : String(err)}\nraw: ${envelopeStr.slice(0, 256)}\n`)
    return 2
  }

  const terminal = envelope.data?.terminal
  const summary = resolvePrintableSummary(envelope, subagentId)

  if (format === 'json') writeOut(envelopeStr.trim() + '\n')
  else if (format === 'summary') writeOut(summary)
  else if (format === 'text') writeOut(summary + '\n')
  else {
    try {
      const subject = typeof (envelope as { subject?: unknown }).subject === 'string'
        ? (envelope as { subject: string }).subject
        : subagentId
      writeOut(formatTranscriptText(readTranscript(subject ?? '')) + '\n')
    } catch (err) {
      writeErr(`cnk run transcript failed: ${err instanceof Error ? err.message : String(err)}\n`)
      return 1
    }
  }

  if (terminal === 'done') return 0
  if (terminal === 'error') return 1
  if (terminal === 'cancelled') return 130
  if (terminal === 'timeout') return 124
  return 2
}

function resolvePrintableSummary(
  envelope: { subject?: string; data?: { summary?: string; summaryTruncated?: boolean } },
  fallbackSubagentId: string | null,
): string {
  const summary = envelope.data?.summary ?? ''
  if (envelope.data?.summaryTruncated !== true) return summary
  const subject = typeof envelope.subject === 'string' ? envelope.subject : fallbackSubagentId
  if (!subject) return summary
  try {
    const transcript = readTranscript(subject)
    for (let i = transcript.rows.length - 1; i >= 0; i--) {
      const row = transcript.rows[i]
      if (row.kind === 'terminal' || row.kind === 'error') return row.text
    }
  } catch {
    // Fall back to the bounded envelope summary; the resultRef remains in JSON output.
  }
  return summary
}

/**
 * Wait for the daemon to write the CE envelope to `notifyPath`. Push wake
 * via `fs.watch` on the parent dir — no polling.
 *
 * Order is critical: install the watcher BEFORE the initial existence check
 * so the daemon cannot write the file in a gap between read-and-watch and
 * leave us blocked forever. After install, run a single `tryRead()` to
 * cover the "daemon got there first" case (file already had data when we
 * started).
 *
 * If `timeoutMs` is set, on expiry: send `cancel` RPC to daemon (so the
 * subagent stops running rather than orphaning), then resolve with a
 * synthetic timeout envelope. The watcher's `resolved` guard ensures the
 * synthetic envelope wins over any later cancel-error envelope the daemon
 * writes in response.
 */
async function waitForTerminal(
  notifyPath: string,
  timeoutMs: number | undefined,
  subagentId: string,
  client: UdsClient,
  dispatchInput: ReturnType<typeof validateDispatchInput>,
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

  return new Promise<string>((resolve) => {
    let resolved = false
    let timer: NodeJS.Timeout | undefined
    const finish = (val: string): void => {
      if (resolved) return
      resolved = true
      watcher.close()
      if (timer) clearTimeout(timer)
      resolve(val)
    }

    // Install watcher FIRST so events between now and the initial tryRead
    // below cannot be lost. Watcher fires on file create + each write; if
    // file is still empty (write not flushed), ignore and wait for next event.
    const watcher = watch(dir, (_event, name) => {
      if (name !== filename) return
      void (async () => {
        const data = await tryRead()
        if (data !== null) finish(data)
      })()
    })

    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        // Send cancel RPC to daemon so the subagent stops running. Do not
        // await — fire-and-forget is fine because daemon's cancel handler is
        // synchronous (writes terminal error + aborts AbortController). The
        // synthetic timeout envelope below resolves the caller; any
        // cancel-error envelope the daemon later writes is dropped by the
        // `resolved` guard.
        client.call('cancel', { subagentId }).catch(() => { /* daemon already terminal or unreachable */ })
        const routeType = selectRouteType({
          agent: dispatchInput.agent,
          parentAgent: dispatchInput.parentAgent,
          routePreference: dispatchInput.routePreference,
        }).routeType
        finish(JSON.stringify({
          specversion: '1.0',
          type: 'dev.cnk.subagent.terminal.v1',
          subject: subagentId,
          data: {
            terminal: 'timeout',
            summary: `cnk run timeout after ${timeoutMs}ms`,
            tokenUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreate5m: 0, cacheCreate1h: 0 },
            burn: buildBurnSummary({
              adapter: dispatchInput.agent,
              model: dispatchInput.model ?? 'claude-sonnet-4-6',
              effort: dispatchInput.effort ?? null,
              routeType,
              terminalKind: 'timeout',
              wallMs: timeoutMs,
              tokenUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreate5m: 0, cacheCreate1h: 0 },
            }),
            wallMs: timeoutMs,
          },
        }))
      }, timeoutMs)
    }

    // Single race-closing read AFTER watcher is installed. Covers the case
    // where the daemon wrote the file before we got here.
    void (async () => {
      const data = await tryRead()
      if (data !== null) finish(data)
    })()
  })
}

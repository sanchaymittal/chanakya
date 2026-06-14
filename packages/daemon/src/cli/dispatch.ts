import { ensureDaemonRunning, sockPath, UdsClient } from '@sanchaymittal/cnk-runtime'
import { validateDispatchInput } from '../execution/dispatch-contract.js'
import { parseSkillManifestJson } from '../harness/skills.js'
import { createRequire } from 'node:module'

const _require = createRequire(import.meta.url)
const pkg = _require('../../package.json') as { version: string }

export interface DispatchCliOptions { expectedVersion?: string; writeOut?: (s: string) => void; spawnFn?: () => Promise<void> }

function writeDispatchValidationError(err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err)
  process.stderr.write(`invalid dispatch payload: ${msg}\n`)
}

export async function runDispatchCli(argv: string[], opts: DispatchCliOptions = {}): Promise<number> {
  const expected = opts.expectedVersion ?? pkg.version
  const writeOut = opts.writeOut ?? ((s) => process.stdout.write(s))
  const args: Record<string, string> = {}
  for (let i = 0; i < argv.length; i += 2) args[argv[i].replace(/^--/, '')] = argv[i + 1] ?? ''

  // C3 — --input-json escape hatch: full payload as JSON, overrides individual
  // flags. Useful when calling from scripts that already serialize payloads.
  let payload: Record<string, unknown>
  if (args['input-json']) {
    try { payload = JSON.parse(args['input-json']) as Record<string, unknown> }
    catch (err) { process.stderr.write(`invalid --input-json: ${err instanceof Error ? err.message : String(err)}\n`); return 1 }
  } else {
    if (!args.intent || !args.agent) {
      process.stderr.write(
        'usage: cnk dispatch --intent <txt> --agent <name> [--model <id>] [--effort <tier>] [--cwd <dir>]\n' +
        '  [--permission-mode default|plan|acceptEdits|bypassPermissions]\n' +
        '  [--sandbox-mode read-only|workspace-write|danger-full-access]\n' +
        '  [--skills-json <json-array>] [--parent-agent <name>] [--route-preference auto|relay|native]\n' +
        '  [--max-retries <number>] [--worktree-base <commit-ish>]\n' +
        '  --notify-exec <cmd> [--notify-exec-args <json-array>] | --notify-file <path>  (required)\n' +
        '  [--parent-context-json <json>]\n' +
        '  [--input-json <full-payload-json>]\n',
      )
      return 1
    }
    if (!args['notify-file'] && !args['notify-exec']) {
      process.stderr.write(
        '--notify-exec <cmd> or --notify-file <path> required.\n' +
        'cnk dispatches MUST commit to a push-delivery target (zero-token-burn architecture).\n' +
        'Recommended: --notify-exec /bin/sh --notify-exec-args \'["-c","cat >> /tmp/out.json"]\' (true push, CE envelope on stdin). ' +
        'Ad-hoc shell fallback: --notify-file /tmp/cnk-out-$$.json then `cat` post-done.\n',
      )
      return 1
    }
    if (args['notify-exec-args'] && !args['notify-exec']) {
      process.stderr.write('--notify-exec-args requires --notify-exec\n')
      return 1
    }
    let execArgs: string[] | undefined
    if (args['notify-exec-args']) {
      try {
        const parsed = JSON.parse(args['notify-exec-args']) as unknown
        if (!Array.isArray(parsed) || !parsed.every((x): x is string => typeof x === 'string')) {
          process.stderr.write('--notify-exec-args must be a JSON array of strings, e.g. \'["-c","cat >> /tmp/x"]\'\n')
          return 1
        }
        execArgs = parsed
      } catch (err) {
        process.stderr.write(`invalid --notify-exec-args: ${err instanceof Error ? err.message : String(err)}\n`)
        return 1
      }
    }
    payload = { intent: args.intent, agent: args.agent }
    if (args.model) payload.model = args.model
    if (args.effort) payload.effort = args.effort
    if (args.cwd) payload.cwd = args.cwd
    if (args['permission-mode']) payload.permissionMode = args['permission-mode']
    if (args['sandbox-mode']) payload.sandboxMode = args['sandbox-mode']
    if (args['parent-agent']) payload.parentAgent = args['parent-agent']
    if (args['route-preference']) payload.routePreference = args['route-preference']
    if (args['max-retries']) {
      const maxRetries = parseInt(args['max-retries'], 10)
      if (isNaN(maxRetries) || maxRetries < 0) {
        process.stderr.write('--max-retries must be a non-negative integer\n')
        return 1
      }
      payload.retryPolicy = { maxRetries }
    }
    if (args['worktree-base']) {
      payload.worktreeBase = args['worktree-base']
    }
    if (args['skills-json']) {
      try {
        payload.skillManifest = parseSkillManifestJson(args['skills-json'])
      } catch (err) {
        process.stderr.write(`invalid --skills-json: ${err instanceof Error ? err.message : String(err)}\n`)
        return 1
      }
    }
    // validateTarget (rpc-tools/subscribe.ts) requires flat
    // {kind:'file', path} / {kind:'exec', cmd, args?} — not nested under `target`.
    const notify: Array<{ kind: 'file'; path: string } | { kind: 'exec'; cmd: string; args?: string[] }> = []
    if (args['notify-exec']) {
      const entry: { kind: 'exec'; cmd: string; args?: string[] } = { kind: 'exec', cmd: args['notify-exec'] }
      if (execArgs !== undefined) entry.args = execArgs
      notify.push(entry)
    }
    if (args['notify-file']) notify.push({ kind: 'file', path: args['notify-file'] })
    payload.notify = notify
    if (args['parent-context-json']) {
      try { payload.parentContext = JSON.parse(args['parent-context-json']) }
      catch (err) { process.stderr.write(`invalid --parent-context-json: ${err instanceof Error ? err.message : String(err)}\n`); return 1 }
    }
  }

  let validatedPayload: ReturnType<typeof validateDispatchInput>
  try {
    validatedPayload = validateDispatchInput(payload)
  } catch (err) {
    writeDispatchValidationError(err)
    return 1
  }

  await ensureDaemonRunning({ spawnFn: opts.spawnFn, expectedVersion: expected })
  const client = new UdsClient(sockPath())
  try {
    const r = await client.call<{ subagentId: string }>('dispatch', validatedPayload)
    writeOut(JSON.stringify(r) + '\n')
    return 0
  } finally { await client.close() }
}

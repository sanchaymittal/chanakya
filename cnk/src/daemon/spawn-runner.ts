/**
 * C1 — daemon-side helper that spawns `cnk run-subagent` as a detached
 * child process. Per spec §6.2: subagents must outlive daemon crashes via
 * detached + setsid. The child writes its own JSONL, fans out to
 * subscribers via the shared sub-store SQLite, and exits when terminal.
 */
import { v4 as uuidv4 } from 'uuid'
import { spawnSubagent } from './spawn-subagent.js'
import { recordSubagent } from './pid-store.js'
import { appendEvent } from '../subagent-store.js'
import { type DispatchInput, type DispatchOutput } from '../tools/dispatch.js'
import { getRegistry } from '../event-protocol/registry.js'
import { insertSub } from '../event-protocol/sub-store.js'
import { genSigningKey } from '../event-protocol/hmac.js'
import { parse } from '../event-protocol/cesql/parser.js'
import { validateTarget } from '../mcp-tools/subscribe.js'
import { openDb } from '../event-protocol/sqlite.js'
import { ulid } from 'ulid'
import type { Sub, NotifyTarget } from '../event-protocol/types.js'

function createTransientSubs(subagentId: string, notify: NotifyTarget[]): void {
  const validated = notify.map(t => validateTarget(t))
  const reg = getRegistry()
  const added: string[] = []
  try {
    openDb().transaction(() => {
      for (const target of validated) {
        const filter = `subject = '${subagentId}' AND type = 'dev.cnk.subagent.terminal.v1'`
        const subId = `sub_${ulid()}`
        const now = new Date().toISOString()
        const sub: Sub = {
          subId,
          filter,
          filterAST: parse(filter),
          target,
          mode: 'structured',
          signed: false,
          oneShot: true,
          signingKey: genSigningKey(),
          signingKeyPrev: null,
          signingKeyPrevValidUntil: null,
          expiresAt: null,
          lastSeenAt: now,
          lastSeqByObject: new Map(),
          failureCount: 0,
          status: 'active',
          consumerLabel: `transient:${subagentId}`,
          createdAt: now,
        }
        insertSub(sub)
        reg.add(sub)
        added.push(subId)
      }
    })()
  } catch (err) {
    for (const id of added) reg.remove(id)
    throw err
  }
}

export interface SpawnRunnerOptions {
  /** Path to compiled cli.js. Defaults to env CNK_CLI_PATH or computed from import.meta.url. */
  cliPath?: string
}

/**
 * Daemon's out-of-process dispatch entrypoint. Performs trust-boundary
 * setup (started event + transient subs) in the daemon, then spawns a
 * detached child to run the adapter pump. Returns the subagentId
 * immediately; the child writes JSONL events asynchronously.
 */
export function spawnRunnerForDispatch(input: DispatchInput, opts: SpawnRunnerOptions = {}): DispatchOutput {
  const subagentId = uuidv4()

  // Setup: subagent_started + transient subs run in the daemon BEFORE the
  // child spawns so:
  //   (a) the caller can immediately observe a non-empty JSONL via tail.
  //   (b) cancel-immediately races see at least one event before terminal.
  appendEvent(subagentId, {
    type: 'subagent_started',
    agent: input.agent,
    model: input.model,
    cwd: input.cwd ?? process.cwd(),
  })
  if (input.notify !== undefined && input.notify.length > 0) {
    createTransientSubs(subagentId, input.notify)
  }

  // Spawn detached child. Child does its own pump + writes JSONL +
  // emits CE envelope on terminal (broker reads sub-store SQLite).
  const childPayload: DispatchInput = {
    ...input,
    _subagentId: subagentId,
    _skipSetup: true,
    notify: undefined, // already created above; child must not duplicate
  }
  const cliPath = opts.cliPath
    ?? process.env.CNK_CLI_PATH
    ?? new URL('../cli.js', import.meta.url).pathname
  const child = spawnSubagent(process.execPath, [cliPath, 'run-subagent', '--json', JSON.stringify(childPayload)], {
    stdio: 'ignore',
    env: { ...process.env },
  })
  child.unref()
  if (!child.pid) {
    throw new Error('failed to spawn run-subagent child (no pid)')
  }
  recordSubagent({ subagentId, pid: child.pid, adapter: input.agent, startedAt: Date.now() })

  return { subagentId }
}

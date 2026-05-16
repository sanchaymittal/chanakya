/**
 * C1 — daemon-side helper that spawns `cnk run-subagent` as a detached
 * child process. Per spec §6.2: subagents must outlive daemon crashes via
 * detached + setsid. The child writes its own JSONL, fans out to
 * subscribers via the shared sub-store SQLite, and exits when terminal.
 */
import { v4 as uuidv4 } from 'uuid'
import { spawnSubagent } from './spawn-subagent.js'
import { getPidStore } from '../event-protocol/registry.js'
import { appendEvent } from '../subagent-store.js'
import { type DispatchInput, type DispatchOutput } from '../tools/dispatch.js'
import { createTransientSubs } from '../event-protocol/transient-subs.js'
import { resolveDispatchModel } from '../adapters/catalog.js'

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
export async function spawnRunnerForDispatch(input: DispatchInput, opts: SpawnRunnerOptions = {}): Promise<DispatchOutput> {
  const subagentId = uuidv4()
  const resolvedModel = resolveDispatchModel(input)

  // Setup: subagent_started + transient subs run in the daemon BEFORE the
  // child spawns so:
  //   (a) the caller can immediately observe a non-empty JSONL via tail.
  //   (b) cancel-immediately races see at least one event before terminal.
  appendEvent(subagentId, {
    type: 'subagent_started',
    agent: input.agent,
    model: resolvedModel,
    cwd: input.cwd ?? process.cwd(),
    intent: input.intent,
    ...(input.parentContext ? { parentContext: input.parentContext } : {}),
  })
  if (input.notify !== undefined && input.notify.length > 0) {
    createTransientSubs(subagentId, input.notify)
  }

  // Spawn detached child. Child does its own pump + writes JSONL +
  // emits CE envelope on terminal (broker reads sub-store SQLite).
  const childPayload: DispatchInput = {
    ...input,
    model: resolvedModel,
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
  await getPidStore().record(subagentId, child.pid, input.agent)

  return { subagentId }
}

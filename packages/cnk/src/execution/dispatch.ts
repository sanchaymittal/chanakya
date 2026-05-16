/**
 * Execution owner for out-of-process dispatch.
 *
 * The daemon validates input, appends the started event, creates transient
 * notify targets, and then spawns a detached child that owns the adapter pump.
 */
import { v4 as uuidv4 } from 'uuid'
import { spawnSubagent } from '../daemon/spawn-subagent.js'
import { getPidStore } from '../event-protocol/registry.js'
import { appendEvent } from '../subagent-store.js'
import { type DispatchInput, type DispatchOutput } from '../tools/dispatch.js'
import { createTransientSubs } from '../event-protocol/transient-subs.js'
import { resolveDispatchModel } from '../adapters/catalog.js'
import { selectRouteType } from '../harness/native-route.js'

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
  const routeType = selectRouteType({
    agent: input.agent,
    parentAgent: input.parentAgent,
    routePreference: input.routePreference,
  }).routeType

  // Setup: subagent_started + transient subs run in the daemon BEFORE the
  // child spawns so:
  //   (a) the caller can immediately observe a non-empty JSONL via tail.
  //   (b) cancel-immediately races see at least one event before terminal.
  appendEvent(subagentId, {
    type: 'subagent_started',
    agent: input.agent,
    model: resolvedModel,
    routeType,
    cwd: input.cwd ?? process.cwd(),
    intent: input.intent,
    ...(input.skillManifest && input.skillManifest.length > 0 ? { skillManifest: input.skillManifest } : {}),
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
  // Explicitly use 'bun' to spawn the subagent.
  const child = spawnSubagent('bun', [cliPath, 'run-subagent', '--json', JSON.stringify(childPayload)], {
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

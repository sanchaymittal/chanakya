import { type DispatchOutput } from '../tools/dispatch.js'
import { tail, type TailInput } from '../tools/tail.js'
import { cancel, type CancelInput } from '../tools/cancel.js'
import { subscribe, type SubscribeInput } from '../mcp-tools/subscribe.js'
import { unsubscribe, type UnsubscribeInput } from '../mcp-tools/unsubscribe.js'
import { listSubscriptions, type ListSubscriptionsInput } from '../mcp-tools/list-subscriptions.js'
import { subPing, type SubPingInput } from '../mcp-tools/sub-ping.js'
import { rotateSigningKey, type RotateSigningKeyInput } from '../mcp-tools/rotate-signing-key.js'
import { validateDispatchInput } from '../mcp/tool-defs.js'
import { spawnRunnerForDispatch } from './spawn-runner.js'

// C2 + C1: daemon-side trust boundary AND out-of-process subagent spawn.
// validateDispatchInput is the canonical boundary for ALL transports (CLI,
// UDS, MCP). spawnRunnerForDispatch spawns the adapter pump in a detached
// child so subagents survive daemon death (spec §6.2).
//
// Override via `_inProcess: true` for tests + the in-process daemon mode
// (startDaemon({inProcess: true})). Out-of-process is the production path.
async function dispatchHandler(params: Record<string, unknown>): Promise<DispatchOutput> {
  const input = validateDispatchInput(params)
  // _inProcess escape hatch — runs adapter inside the daemon for tests &
  // legacy callers. Default = spawn detached child (spec §6.2).
  const inProcess = (params as { _inProcess?: boolean })._inProcess === true
  if (inProcess) {
    const { dispatch } = await import('../tools/dispatch.js')
    const out = dispatch(input)
    // Strip the internal pump promise — wire format is plain JSON.
    return { subagentId: out.subagentId }
  }
  return spawnRunnerForDispatch(input)
}

export const HANDLERS = {
  dispatch: dispatchHandler,
  tail,
  cancel,
  subscribe,
  unsubscribe,
  list_subscriptions: listSubscriptions,
  sub_ping: subPing,
  rotate_signing_key: rotateSigningKey,
} as const

export type HandlerName = keyof typeof HANDLERS

import { type DispatchOutput } from '../tools/dispatch.js'
import { tail, type TailInput } from '../tools/tail.js'
import { cancel, type CancelInput } from '../tools/cancel.js'
import { subscribe, type SubscribeInput } from '../mcp-tools/subscribe.js'
import { unsubscribe, type UnsubscribeInput } from '../mcp-tools/unsubscribe.js'
import { listSubscriptions, type ListSubscriptionsInput } from '../mcp-tools/list-subscriptions.js'
import { subPing, type SubPingInput } from '../mcp-tools/sub-ping.js'
import { rotateSigningKey, type RotateSigningKeyInput } from '../mcp-tools/rotate-signing-key.js'
import { validateDispatchInput } from '../execution/dispatch-contract.js'
import { spawnRunnerForDispatch } from '../execution/dispatch.js'

// C2 + C1: daemon-side trust boundary AND out-of-process subagent spawn.
// validateDispatchInput is the canonical boundary for ALL transports (CLI,
// UDS, MCP) — strips all underscore-prefixed internal flags so callers
// cannot target another subagent's JSONL via _subagentId, skip audit
// events via _skipSetup, or bypass spec §6.2 via _inProcess.
// spawnRunnerForDispatch spawns the adapter pump in a detached child so
// subagents survive daemon death.
async function dispatchHandler(params: Record<string, unknown>): Promise<DispatchOutput> {
  const input = validateDispatchInput(params)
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

import { dispatch, type DispatchInput, type DispatchOutput } from '../tools/dispatch.js'
import { tail, type TailInput } from '../tools/tail.js'
import { cancel, type CancelInput } from '../tools/cancel.js'
import { subscribe, type SubscribeInput } from '../mcp-tools/subscribe.js'
import { unsubscribe, type UnsubscribeInput } from '../mcp-tools/unsubscribe.js'
import { listSubscriptions, type ListSubscriptionsInput } from '../mcp-tools/list-subscriptions.js'
import { subPing, type SubPingInput } from '../mcp-tools/sub-ping.js'
import { rotateSigningKey, type RotateSigningKeyInput } from '../mcp-tools/rotate-signing-key.js'
import { validateDispatchInput } from '../mcp/tool-defs.js'

// C2: daemon-side trust boundary. validateDispatchInput is the canonical
// boundary for ALL transports (CLI, UDS, MCP). MCP shim still validates
// early for fast user feedback, but the daemon enforces it regardless.
async function dispatchHandler(params: Record<string, unknown>): Promise<DispatchOutput> {
  const input = validateDispatchInput(params)
  return dispatch(input)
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

import { dispatch, type DispatchInput } from '../tools/dispatch.js'
import { tail, type TailInput } from '../tools/tail.js'
import { cancel, type CancelInput } from '../tools/cancel.js'
import { subscribe, type SubscribeInput } from '../mcp-tools/subscribe.js'
import { unsubscribe, type UnsubscribeInput } from '../mcp-tools/unsubscribe.js'
import { listSubscriptions, type ListSubscriptionsInput } from '../mcp-tools/list-subscriptions.js'
import { subPing, type SubPingInput } from '../mcp-tools/sub-ping.js'
import { rotateSigningKey, type RotateSigningKeyInput } from '../mcp-tools/rotate-signing-key.js'

export const HANDLERS = {
  dispatch,
  tail,
  cancel,
  subscribe,
  unsubscribe,
  list_subscriptions: listSubscriptions,
  sub_ping: subPing,
  rotate_signing_key: rotateSigningKey,
} as const

export type HandlerName = keyof typeof HANDLERS
